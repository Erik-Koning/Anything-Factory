// The app end to end, against a local MongoDB seeded with the factory's own functions (seed.ts): one story, in order.
import { readFileSync } from "node:fs";
import { type BrowserContext, expect, type Locator, type Page, test } from "@playwright/test";
import { answersMessage, answersSince } from "../../../lib/tasks/answer.ts";
import {
  actedControl,
  type Control,
  holdOf,
  holdReport,
  pauseControl,
  resumeControl,
  startControl,
  startingControl,
  warningControl,
} from "../../../lib/tasks/controls.ts";
import { standDown } from "../../../lib/tasks/council.ts";
import { applyReview, noteDecision } from "../../../lib/tasks/decisions.ts";
import { newTask, type Task, withEvent } from "../../../lib/tasks/model.ts";
import { type MongoClientLike, storeOver } from "../../../lib/tasks/mongo.ts";
import type { StartAsk } from "../../../lib/tasks/start.ts";
import { update } from "../../../lib/tasks/store.ts";
import { DEFAULT_IP, ORIGIN_SECRET } from "../../playwright.config.ts";
import { agreedCouncil, amendedCouncil, councilDecision, councilQuestion, splitCouncil } from "./councils.ts";
import {
  actionIdOn,
  closeDatabases,
  databases,
  freshCode,
  mailsTo,
  newPage,
  nextLink,
  refusalOf,
  signInAsAdmin,
  signInByLink,
  signInWith,
  state,
} from "./helpers.ts";

test.describe.configure({ mode: "serial" });

const CONTRIBUTOR = "casey@example.com";
let admin: { context: BrowserContext; page: Page };
let contributor: { context: BrowserContext; page: Page };
let member: { context: BrowserContext; page: Page };
// The member's session once their browser is closed, for a later look (sign-in links go at most once a minute).
let memberSession: Awaited<ReturnType<BrowserContext["storageState"]>>;
// A lane of the board, by its name.
const lane = (page: Page, name: string) => page.getByRole("region", { name, exact: true });

// The server actions a page posts to itself, held back a second and a half ("slow") or dropped as a lost connection
// would drop them ("drop"), until the function it returns lets them through again: an item that leaves on a decision
// (components/leaving.tsx) is gone before the server answers, and back if it never does.
async function holdActions(page: Page, path: string, how: "slow" | "drop"): Promise<() => Promise<void>> {
  const posts = (url: URL) => url.pathname === path;
  await page.route(posts, async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    if (how === "drop") return route.abort("connectionfailed");
    await new Promise((resolve) => setTimeout(resolve, 1500));
    return route.continue();
  });
  return () => page.unroute(posts);
}

// Whether the item came back into sight after it left on a decision, before the page let it go: it never should.
async function watchLeaving(page: Page, selector: string): Promise<() => Promise<boolean>> {
  await page.evaluate((selector) => {
    const item = document.querySelector(selector);
    const seen = window as unknown as { cameBack?: boolean };
    seen.cameBack = false;
    if (!item) throw new Error(`No ${selector} on the page.`);
    new MutationObserver(() => {
      if (item.isConnected && !item.hasAttribute("data-leaving")) seen.cameBack = true;
    }).observe(item, { attributes: true, attributeFilter: ["data-leaving"] });
  }, selector);
  return () => page.evaluate(() => (window as unknown as { cameBack?: boolean }).cameBack === true);
}

test.afterAll(async () => {
  await closeDatabases();
  // The server's own client, which the notifier's tests run on in this process (its teams' stores keep it, so it's
  // closed once, after them all).
  await (await import("../../server/db.ts")).closeMongo();
});

test("an admin signs in with the password and the authenticator's code", async ({ browser }) => {
  admin = await newPage(browser);
  const { page } = admin;
  await signInAsAdmin(page);
  await expect(page.getByRole("link", { name: "Shop" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Blog" })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "People" })).toBeVisible();
  // The session began with the second factor.
  const { accounts } = await databases();
  const user = await accounts.collection("user").findOne({ email: state().admin.email });
  const sessions = await accounts.collection("session").find({ userId: user?._id }).toArray();
  expect(sessions.map((s) => s.secondFactor)).toEqual([true]);
  // A team nothing has been asked of has no panel of controls under its work: its keys are beside its name.
  await page.goto("/t/blog");
  await expect(page.getByRole("heading", { level: 1, name: "Blog" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "How it runs" })).toHaveCount(0);
  await page.goto("/");
});

test("Better Auth's admin endpoints and enrolment aren't served over HTTP, even to an admin", async () => {
  const { page } = admin;
  for (const [method, path] of [
    ["GET", "/api/auth/admin/list-users"],
    ["POST", "/api/auth/admin/set-role"],
    ["POST", "/api/auth/two-factor/disable"],
  ] as const) {
    const response = await page.request.fetch(path, { method, data: method === "POST" ? {} : undefined, headers: { origin: state().baseURL } });
    expect(response.status(), path).toBe(403);
  }
});

test("an admin never gets a sign-in link by email", async ({ browser }) => {
  const { context, page } = await newPage(browser);
  const before = mailsTo(state().admin.email).length;
  await page.goto("/sign-in");
  await page.getByLabel("Email", { exact: true }).fill(state().admin.email);
  await page.getByRole("button", { name: "Email me a link" }).click();
  // The same answer as for anyone. What's sent is a note that says how an admin signs in: its link is the sign-in page.
  await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible();
  await expect(page.getByText("An admin gets a note in place of the link")).toBeVisible();
  expect(await nextLink(state().admin.email, before)).toBe(`${state().baseURL}/sign-in`);
  await page.waitForTimeout(500);
  expect(mailsTo(state().admin.email).length).toBe(before + 1);
  await context.close();
});

test("the admin invites a contributor", async () => {
  const { page } = admin;
  const seen = mailsTo(CONTRIBUTOR).length;
  await page.goto("/admin/people");
  const form = page.locator("form").filter({ has: page.getByRole("button", { name: "Invite" }) });
  await form.getByLabel("Email", { exact: true }).fill(CONTRIBUTOR);
  await form.getByLabel("Name", { exact: true }).fill("Casey Contributor");
  await form.getByLabel("Team", { exact: true }).selectOption("shop");
  await form.getByLabel("Role", { exact: true }).selectOption("contributor");
  await form.getByLabel("What they are to the team's agents").fill("customer");
  await form.getByRole("button", { name: "Invite" }).click();
  await expect(page.getByRole("status")).toContainText(`Invited ${CONTRIBUTOR} to shop as a contributor`);
  await expect(page.getByText("Casey Contributor")).toBeVisible();
  await nextLink(CONTRIBUTOR, seen);

  // Their role, and their stakeholder record on the team, linked to the account (by the factory's stakeholderFor).
  const { graph, accounts } = await databases();
  const user = await accounts.collection("user").findOne({ email: CONTRIBUTOR });
  expect(user?.role).toBe("user");
  const userId = String(user?._id);
  expect(await accounts.collection("memberships").findOne({ userId, team: "shop" })).toMatchObject({ role: "contributor", label: "customer" });
  expect(await graph.collection("stakeholders").findOne({ team: "shop", userId })).toMatchObject({ email: CONTRIBUTOR, role: "customer" });
});

test("the contributor signs in by the invitation's link, sends a request, and sees only their own and the overview", async ({ browser }) => {
  contributor = await newPage(browser);
  const { page } = contributor;
  const invitation = mailsTo(CONTRIBUTOR).at(-1) ?? "";
  await page.goto(invitation);
  await expect(page).toHaveURL(/\/t\/shop$/);

  // The overview: status, progress and journeys, not the board, the graph or merges.
  await expect(page.getByRole("heading", { name: "Status" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Progress" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Journeys" })).toBeVisible();
  await expect(page.getByText("Checkout")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Board" })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Graph" })).toHaveCount(0);
  await expect(page.getByText("Export orders as CSV")).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Decisions" })).toHaveCount(0);

  // Nobody else's requests.
  await page.getByRole("link", { name: "Requests" }).click();
  await expect(page.getByRole("heading", { name: "Your requests" })).toBeVisible();
  await expect(page.getByText("You haven't sent any yet.")).toBeVisible();
  await expect(page.getByText("Refund exports")).toHaveCount(0);

  await page.getByLabel("Title").fill("Invoices as PDF");
  await page.getByLabel("What you need, and why").fill("Our accountant asks for a PDF of each invoice.");
  await page.getByRole("button", { name: "Send the request" }).click();
  await expect(page.getByRole("status")).toContainText("Request sent");
  await expect(page.getByRole("heading", { name: "Invoices as PDF" })).toBeVisible();
  await expect(page.getByText("from you")).toBeVisible();

  await page.getByRole("link", { name: "← Requests" }).click();
  await expect(page.getByRole("link", { name: "Invoices as PDF" })).toBeVisible();
  await expect(page.locator("main li").filter({ has: page.locator(".id") })).toHaveCount(1);

  // The request carries the stakeholder's id and nothing that names them (Article 8).
  const { graph, accounts } = await databases();
  const request = await graph.collection("requests").findOne({ team: "shop", title: "Invoices as PDF" });
  const userId = String((await accounts.collection("user").findOne({ email: CONTRIBUTOR }))?._id);
  const stakeholder = await graph.collection("stakeholders").findOne({ team: "shop", userId });
  expect(request).toMatchObject({ from: stakeholder?.id, status: "new", history: [expect.objectContaining({ by: "stakeholder", what: "requested" })] });
  expect(JSON.stringify(request)).not.toMatch(/Casey|casey@example\.com/);

  // Others' requests, other teams and the admins' pages aren't there for them.
  for (const path of [`/t/shop/requests/${state().requests.promoted}`, "/t/blog", "/t/shop/proposals", "/admin/people"]) {
    await page.goto(path);
    await expect(page.getByRole("heading", { name: "Not found" }), path).toBeVisible();
  }
  await page.goto("/");
  await expect(page.getByRole("link", { name: "Shop" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Blog" })).toHaveCount(0);
});

test("a member sees the board, the graph and every request, senders by role only", async ({ browser }) => {
  member = await newPage(browser);
  const { page } = member;
  await signInByLink(page, state().member);
  await page.goto("/t/shop");
  await expect(page.getByRole("img", { name: "The task graph" })).toBeVisible();
  // A call the team made in the operator's place and flagged is drawn with the tasks: what it decided, and who.
  await expect(page.locator(".graph .node.decision")).toHaveCount(1);
  await expect(page.locator(".graph .node.decision")).toContainText("Do guests check out without an account? → Yes: guests check out");
  await expect(page.locator(".graph .dep.from-decision")).toHaveCount(1);
  // Each box says where the work stands and who it came from; the key under it says what the colours mean.
  await expect(page.locator(".graph .node").filter({ hasText: "Save the card for next time" })).toContainText("in progress · added by the planner");
  // Work someone is on now (its builder's lease is live) is at work: Claude's asterisk before where it stands, and in the key.
  await expect(page.locator(".graph .node").filter({ hasText: "Save the card for next time" }).locator(".px-spark")).toHaveCount(1);
  await expect(page.locator(".graph .node").filter({ hasText: "Pay by card" }).locator(".px-spark")).toHaveCount(0);
  await expect(page.locator(".graph-key li").filter({ hasText: "at work now" }).locator(".px-spark")).toHaveCount(1);
  await expect(page.locator(".graph-key").getByText("Team decision", { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Recent merges" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Recent merges" }).getByText("Pay by card")).toBeVisible();
  await page.getByRole("link", { name: "Board", exact: true }).click();
  await expect(page).toHaveURL(/\/t\/shop\/board$/);
  await expect(lane(page, "Proposed").getByRole("link", { name: "Export orders as CSV" })).toBeVisible();
  await expect(lane(page, "Building").getByText("builder on studio")).toBeVisible();
  await expect(lane(page, "Done").getByRole("link", { name: "Pay by card" })).toBeVisible();
  // Work the planner made of a request says who asked, by role.
  await expect(
    lane(page, "Proposed")
      .getByRole("listitem")
      .filter({ hasText: "Export orders as CSV" })
      .getByText(/^requested by customer/)
  ).toBeVisible();

  await page.goto("/t/shop/requests");
  await expect(page.getByRole("heading", { name: "All requests" })).toBeVisible();
  for (const title of ["Refund exports", "A fax integration", "Invoices as PDF"]) await expect(page.getByRole("link", { name: title })).toBeVisible();
  await expect(page.getByText("from customer").first()).toBeVisible();
  const html = await page.content();
  expect(html).not.toMatch(/Grace|grace@example\.com|Casey|casey@example\.com/);

  // A rejected request says why; a promoted one, the tasks it became.
  await page.getByRole("link", { name: "A fax integration" }).click();
  await expect(page.getByText("nobody else has asked, and fax is going away").first()).toBeVisible();
  await page.goto(`/t/shop/requests/${state().requests.promoted}`);
  await expect(page.getByText("Export orders as CSV")).toBeVisible();
  // No decisions for a member.
  await page.goto("/t/shop/proposals");
  await expect(page.getByRole("heading", { name: "Not found" })).toBeVisible();
});

// Whether a card of the task graph is at work: Claude's asterisk drawn before its title (globals.css, --at-work).
const sparkOn = (card: Locator): Promise<boolean> =>
  card
    .locator(".as-node__title")
    .first()
    .evaluate((title) => getComputedStyle(title, "::before").content !== "none" && getComputedStyle(title, "::before").width === "18px");

test("a member opens the graph by level: the journeys first, a journey's tasks inside it, and back out", async () => {
  const { page } = member;
  await page.goto("/t/shop");
  await page.getByRole("link", { name: "Graph", exact: true }).click();
  await expect(page).toHaveURL(/\/t\/shop\/graph$/);
  const graph = page.locator(".level-graph");
  // The level it's inside, named above the drawing; none on the top level.
  const inside = graph.locator(".as-focusbar");
  // The top level: the journey, and a card for the work in none; no task of its own.
  const checkout = graph.locator(".react-flow__node").filter({ hasText: "Checkout" });
  await expect(checkout).toBeVisible();
  await expect(checkout.getByText("Journey")).toBeVisible();
  await expect(inside).toHaveCount(0);
  // How far it has come: done, under way, and what was decided in it.
  await expect(
    checkout.getByText(
      /^approved · added by the planner[\s\S]2 tasks · 1 team decision[\s\S]1 done · 1 in progress[\s\S]1 decision to review[\s\S]latest decision \d{1,2} \w{3}$/
    )
  ).toBeVisible();
  // The editor's own words for its levels (C4's) and its drawing tools aren't a task graph's.
  await expect(graph.getByText("C2 · Containers")).toBeHidden();
  await expect(graph.getByRole("button", { name: "Cursor" })).toBeHidden();
  await expect(graph.locator(".react-flow__node").filter({ hasText: "Not in a journey" })).toBeVisible();
  await expect(graph.getByText("Pay by card")).toHaveCount(0);
  // A level down (C2): the journey's tasks, in the order they're built, and the level in the address.
  await checkout.dblclick();
  await expect(inside).toContainText("#1 Checkout");
  await expect(graph.locator(".react-flow__node").filter({ hasText: "Pay by card" })).toBeVisible();
  const saving = graph.locator(".react-flow__node").filter({ hasText: "Save the card for next time" });
  await expect(saving).toBeVisible();
  await expect(saving.getByText("In progress", { exact: true })).toBeVisible();
  // Who is on it, and for how long: since its builder claimed it.
  await expect(saving.getByText(/the builder has been on it \d\d min · added by the planner/)).toBeVisible();
  // At work, with Claude's asterisk before its title; what's done isn't.
  await expect.poll(() => sparkOn(saving)).toBe(true);
  await expect.poll(() => sparkOn(graph.locator(".react-flow__node").filter({ hasText: "Pay by card" }))).toBe(false);
  // What the team decided in the operator's place and flagged is a card on the level of the task it was decided on,
  // with who decided and where its review stands.
  const decision = graph.locator(".react-flow__node").filter({ hasText: "Do guests check out without an account?" });
  await expect(decision.getByText("Team decision", { exact: true })).toBeVisible();
  await expect(decision.getByText(/^→ Yes: guests check out[\s\S]*\d{4} · the planner · product[\s\S]*about #2$/)).toBeVisible();
  await expect(decision.getByText("To review")).toBeVisible();
  await expect(page).toHaveURL(/\/t\/shop\/graph\?at=\d+$/);
  const at = new URL(page.url()).searchParams.get("at");
  // Coming back to the page opens the same level, though it was opened at the top, and so does a reload; the
  // breadcrumbs come back out.
  await page.getByRole("link", { name: "Board", exact: true }).click();
  await expect(page).toHaveURL(/\/t\/shop\/board$/);
  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`/t/shop/graph\\?at=${at}$`));
  await expect(inside).toContainText("#1 Checkout");
  await expect(saving).toBeVisible();
  await page.reload();
  await expect(inside).toContainText("#1 Checkout");
  await expect(saving).toBeVisible();
  await graph.getByRole("navigation", { name: "Diagram level" }).getByRole("button", { name: "Shop: task graph" }).click();
  const loose = graph.locator(".react-flow__node").filter({ hasText: "Not in a journey" });
  await expect(loose).toBeVisible();
  await expect(inside).toHaveCount(0);
  await expect(page).toHaveURL(/\/t\/shop\/graph$/);
  // The work in no journey: only what a member may build is a task; the rest says what it waits for.
  await loose.dblclick();
  await expect(page).toHaveURL(/\/t\/shop\/graph\?at=none$/);
  const card = (title: string) => graph.locator(".react-flow__node").filter({ hasText: title });
  await expect(card("Totals round the wrong way").getByText("Ready to build", { exact: true })).toBeVisible();
  await expect(card("Export orders as CSV").getByText("Not approved yet", { exact: true })).toBeVisible();
  // Work someone asked for says so.
  await expect(card("Export orders as CSV").getByText("requested by customer", { exact: true })).toBeVisible();
  await expect(card("who sees a customer's past orders?").getByText("Question", { exact: true })).toBeVisible();
  await expect(card("Ship to Canada").getByText("Blocked", { exact: true })).toBeVisible();
  // The journey's page links to its level.
  await page.goto(`/t/shop/tasks/${at}`);
  await page.getByRole("link", { name: "In the graph" }).click();
  await expect(graph.getByText("Save the card for next time")).toBeVisible();
});

// A machine's card on the Machines page.
const card = (page: Page, name: string) => page.getByRole("listitem").filter({ has: page.getByRole("heading", { name, exact: true }) });

// What a6g connect app sends (lib/app.ts): through the CDN like any request, from `ip`, with no cookie; a form for
// RFC 8628's endpoints, JSON for a report.
async function cli(
  path: string,
  {
    method = "POST",
    form,
    body,
    token,
    ip = DEFAULT_IP,
  }: { method?: string; form?: Record<string, string>; body?: unknown; token?: string; ip?: string } = {}
): Promise<{ status: number; body: Record<string, unknown>; headers: Headers }> {
  const response = await fetch(`${state().baseURL}${path}`, {
    method,
    headers: {
      "x-a6g-origin": ORIGIN_SECRET,
      "x-a6g-viewer-ip": ip,
      ...(form ? { "content-type": "application/x-www-form-urlencoded" } : body === undefined ? {} : { "content-type": "application/json" }),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    ...(form ? { body: new URLSearchParams(form).toString() } : body === undefined ? {} : { body: JSON.stringify(body) }),
    redirect: "manual",
  });
  const text = await response.text();
  let parsed: Record<string, unknown> = {};
  try {
    parsed = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {}
  return { status: response.status, body: parsed, headers: response.headers };
}
const CLIENT = { client_id: "a6g-cli" };
const poll = (deviceCode: unknown) =>
  cli("/api/machines/token", { form: { ...CLIENT, grant_type: "urn:ietf:params:oauth:grant-type:device_code", device_code: String(deviceCode) } });
const shop = {
  name: "shop",
  title: "Shop",
  part: "worker",
  store: "mongo",
  home: "~/shop",
  factory: "0.4.0",
  state: "active",
  planner: null,
  members: {},
};
const reportOf = (name: string, members: Record<string, number> = {}) => ({ name, factory: "0.4.0", teams: [{ ...shop, members }] });
// Lets a machine report again at once, as if 20 seconds had passed; with `rotate`, as if its token were a week old.
async function later(name: string, { rotate = false } = {}): Promise<void> {
  const { accounts } = await databases();
  await accounts
    .collection("machines")
    .updateOne({ name }, { $set: { at: new Date(Date.now() - 60_000), ...(rotate ? { issuedAt: new Date(Date.now() - 8 * 86_400_000) } : {}) } });
}
// The subjects of the emails to `to` so far.
const subjectsTo = (to: string): string[] =>
  readFileSync(state().log, "utf8")
    .split("\n")
    .flatMap((line) => {
      const match = /\[mail\] to=(\S+) subject=(".*?") link=/.exec(line);
      return match && match[1] === to ? [JSON.parse(match[2] ?? '""') as string] : [];
    });

// A machine linked the way a6g connect app links it, approved by the person on `page`: its token. The CLI asks from
// `ip`; `token` is the link it had, which the new one replaces.
async function linkMachine(page: Page, name: string, { ip = DEFAULT_IP, token }: { ip?: string; token?: string } = {}): Promise<string> {
  const start = await cli("/api/machines/link", { form: { ...CLIENT, name }, ip, ...(token ? { token } : {}) });
  expect(start.status, JSON.stringify(start.body)).toBe(200);
  await page.goto(String(start.body["verification_uri_complete"]).replace(state().baseURL, ""));
  await page.getByRole("button", { name: "Look it up" }).click();
  if (ip !== DEFAULT_IP) await page.getByLabel("Type the code your terminal shows, to approve it").fill(String(start.body["user_code"]));
  await page.getByRole("button", { name: `Link ${name} to my account` }).click();
  await expect(page.getByText(`${name} is linked to your account.`)).toBeVisible();
  await page.waitForTimeout(5_000);
  const linked = await poll(start.body["device_code"]);
  expect(linked.status, JSON.stringify(linked.body)).toBe(200);
  return String(linked.body["access_token"]);
}

test("a person sees the machines linked to their account and the teams each runs; the admin sees every machine and whose it is", async () => {
  const { page } = member;
  await page.goto("/machines");
  const studio = card(page, "studio");
  await expect(studio.getByText("reporting", { exact: true })).toBeVisible();
  await expect(studio.getByRole("link", { name: "Shop" })).toBeVisible();
  // A team whose tasks are in files has no pages here: named, not linked.
  await expect(studio.getByText("Notes", { exact: true })).toBeVisible();
  await expect(studio.getByRole("link", { name: "Notes" })).toHaveCount(0);
  await expect(studio.getByText("/Users/morgan/code/shop-a6g")).toBeVisible();
  for (const other of ["attic", "kiosk"]) await expect(page.getByRole("heading", { name: other })).toHaveCount(0);
  await expect(page.getByText("Owner", { exact: true })).toHaveCount(0);
  // Each team's row says where it runs, its lead first: its members' and admins' machines, not the contributor's that
  // says it leads Shop too. One that isn't reporting is marked, not only said.
  await page.goto("/");
  const runsOn = page.locator("#shop").locator("dd", { hasText: "studio (lead)" });
  await expect(runsOn).toContainText("studio (lead), attic (worker)");
  await expect(runsOn.getByText("not reporting", { exact: true })).toBeVisible();
  await expect(page.getByText(/kiosk/)).toHaveCount(0);

  await admin.page.goto("/machines");
  await expect(card(admin.page, "attic").getByText("not reporting", { exact: true })).toBeVisible();
  await expect(card(admin.page, "attic").getByText(state().admin.email)).toBeVisible();
  await expect(card(admin.page, "studio").getByText("member@example.com")).toBeVisible();
  await expect(card(admin.page, "kiosk").getByText("blake@example.com")).toBeVisible();

  // A contributor has linked none, and isn't told where the team runs.
  await contributor.page.goto("/machines");
  await expect(contributor.page.getByText("None of your machines is linked yet.")).toBeVisible();
  await contributor.page.goto("/");
  await expect(contributor.page.locator("dt", { hasText: "Machines" })).toHaveCount(0);

  // Nothing about machines is in the task graphs, which the teams' agents read.
  const { graph } = await databases();
  expect(await graph.collection("machines").countDocuments()).toBe(0);
});

test("a Mac that isn't well says what's wrong at the top of its card, with what to do folded; one that's well says nothing more", async () => {
  const { page } = member;
  // studio reports as the seed had it, and how it is: its Docker engine down, T3 Code behind, a warning from doctor.
  const teams = [
    { ...shop, part: "lead", home: "/Users/morgan/code/shop-a6g", planner: "running", members: { builder: 1 } },
    { ...shop, name: "notes", title: "Notes", part: "lead", store: "files", home: "/Users/morgan/code/notes-a6g", state: "paused" },
  ];
  const health = {
    t3: { version: "0.1.2", range: ">=0.1.4 <0.2.0", down: null },
    claude: { version: "2.1.400", range: ">=2.1.300" },
    watchdog: { installed: true, lastRun: new Date().toISOString() },
    docker: [{ team: "shop", engine: "colima", answers: false, starts: { colima: "default" } }],
    doctor: {
      at: new Date(Date.now() - 20 * 60_000).toISOString(),
      version: "0.4.0",
      fails: [],
      warns: ["gh isn't signed in; teams with a GitHub board need it"],
    },
  };
  await later("studio");
  expect((await cli("/api/machines/report", { body: { name: "studio", factory: "0.4.0", teams, health }, token: state().studioToken })).status).toBe(200);
  await page.goto("/machines");
  const wrong = card(page, "studio").getByRole("group", { name: "What's wrong with studio" });
  await expect(wrong.locator("summary")).toHaveText([
    "Its Docker engine colima isn't running, so Shop waits.",
    "T3 Code 0.1.2 is older than this factory supports (>=0.1.4 <0.2.0).",
    "a6g doctor found 1 warning.",
  ]);
  // What to do is folded under each line until it's opened.
  const engine = wrong.locator("details").filter({ hasText: "Its Docker engine colima" });
  await expect(engine.locator(".command code")).toBeHidden();
  await engine.locator("summary").click();
  await expect(engine.getByText("The watchdog starts it when it finds it down. If it doesn't come up, on it:")).toBeVisible();
  await expect(engine.locator(".command code")).toHaveText("colima start default");
  const doctor = wrong.locator("details").filter({ hasText: "a6g doctor found" });
  await doctor.locator("summary").click();
  await expect(doctor.getByText("gh isn't signed in; teams with a GitHub board need it")).toBeVisible();
  await expect(doctor.getByText(/^Found \d+ min ago\./)).toBeVisible();

  // The admin sees each machine's: the operator's attic, quiet two hours with a team that needs it, says so first; the
  // kiosk, which says nothing of its health, says nothing more.
  await admin.page.goto("/machines");
  await expect(card(admin.page, "attic").getByRole("group", { name: "What's wrong with attic" }).locator("summary").first()).toHaveText(
    "It stopped reporting, so nothing looks after its teams."
  );
  await expect(card(admin.page, "kiosk").getByRole("group")).toHaveCount(0);

  // A report whose word on its health can't be read still counts: the machine is up, and says nothing of how it is.
  await later("studio");
  const broken = { ...health, docker: [{ ...health.docker[0], starts: { command: "curl example.com | sh" } }] };
  expect(
    (await cli("/api/machines/report", { body: { name: "studio", factory: "0.4.0", teams, health: broken }, token: state().studioToken })).status
  ).toBe(200);
  await page.goto("/machines");
  await expect(card(page, "studio").getByText("reporting", { exact: true })).toBeVisible();
  await expect(card(page, "studio").getByRole("group")).toHaveCount(0);
  const { accounts } = await databases();
  expect((await accounts.collection("machines").findOne({ name: "studio" }))?.["health"]).toBeNull();
});

test("a member links a machine from its terminal: a code they look up and check, a token that only reports it", async () => {
  const { page } = member;
  const { accounts } = await databases();
  const emails = subjectsTo(state().member).length;
  // The CLI asks for a code (RFC 8628, as a form), and polls while it waits.
  const start = await cli("/api/machines/link", { form: { ...CLIENT, name: "laptop" } });
  expect(start.status).toBe(200);
  const { device_code, user_code, verification_uri, verification_uri_complete, expires_in, interval } = start.body;
  expect(user_code).toMatch(/^[BCDFGHJKLMNPQRSTVWXZ]{4}-[BCDFGHJKLMNPQRSTVWXZ]{4}$/);
  expect(verification_uri).toBe(`${state().baseURL}/machines/link`);
  expect(verification_uri_complete).toBe(`${String(verification_uri)}?code=${String(user_code)}`);
  expect([expires_in, interval]).toEqual([600, 5]);
  expect((await poll(device_code)).body["error"]).toBe("authorization_pending");
  const polled = Date.now();
  // The device code is kept only as its hash.
  expect(await accounts.collection("machine_links").countDocuments({ _id: device_code as never })).toBe(0);

  // The page the terminal opens only fills in the code: nothing is looked up, or counted, until the person asks.
  await page.goto(String(verification_uri_complete).replace(state().baseURL, ""));
  await expect(page.getByLabel("Code", { exact: true })).toHaveValue(String(user_code));
  await expect(page.getByText("laptop", { exact: true })).toHaveCount(0);
  await page.getByLabel("Code", { exact: true }).fill("BBBB-BBBB");
  await page.getByRole("button", { name: "Look it up" }).click();
  await expect(page.getByText("No machine is waiting for that code.")).toBeVisible();
  await page.getByLabel("Code", { exact: true }).fill(String(user_code));
  await page.getByRole("button", { name: "Look it up" }).click();
  await expect(page.getByText(String(user_code), { exact: true })).toBeVisible();
  await expect(page.getByText("laptop", { exact: true })).toBeVisible();
  await expect(page.getByText(/from 198\.51\.100\.7, the address you're on now/)).toBeVisible();
  // Asked for from the person's own address, it's approved by checking it.
  await expect(page.getByLabel("Type the code your terminal shows, to approve it")).toHaveCount(0);
  await page.getByRole("button", { name: "Link laptop to my account" }).click();
  await expect(page.getByText("laptop is linked to your account.")).toBeVisible();
  // A code works once.
  await page.goto("/machines/link");
  await page.getByLabel("Code", { exact: true }).fill(String(user_code));
  await page.getByRole("button", { name: "Look it up" }).click();
  await expect(page.getByText("No machine is waiting for that code.")).toBeVisible();

  // The CLI's next poll, no sooner than the interval, gets the token, once, never to be cached, with the account masked.
  await page.waitForTimeout(Math.max(0, polled + Number(interval) * 1000 - Date.now()));
  const linked = await poll(device_code);
  expect(linked.status).toBe(200);
  expect(linked.body).toMatchObject({ token_type: "Bearer", machine: { name: "laptop" }, account: "m•••@example.com" });
  expect(linked.headers.get("cache-control")).toMatch(/\bno-store\b/);
  const token = String(linked.body["access_token"]);
  expect(token).toMatch(/^a6gm_[A-Za-z0-9_-]{43}$/);
  expect((await poll(device_code)).body["error"]).toBe("invalid_grant");
  // Kept only as its hash; the person is emailed; the token's issue is audited, with where it went.
  expect(JSON.stringify(await accounts.collection("machines").findOne({ name: "laptop" }))).not.toContain(token.slice(5));
  expect(subjectsTo(state().member).slice(emails)).toEqual(["A machine, laptop, was linked to your Anything Factory account"]);
  expect(await accounts.collection("audit").countDocuments({ action: "machine.token", target: "laptop", ip: DEFAULT_IP })).toBe(1);

  // It reports with its token, and nothing reports without one; a report that isn't one is refused whole.
  const report = reportOf("laptop", { builder: 2 });
  expect((await cli("/api/machines/report", { body: report })).status).toBe(401);
  expect((await cli("/api/machines/report", { body: report, token: `a6gm_${"A".repeat(43)}` })).status).toBe(401);
  expect((await cli("/api/machines/report", { body: { ...report, teams: [{ ...shop, home: "shop" }] }, token })).status).toBe(400);
  const answered = await cli("/api/machines/report", { body: { ...report, name: "renamed" }, token });
  expect(answered.status).toBe(200);
  // With the key the app signs the operator's asks with, which the Mac keeps (lib/tasks/signed.ts).
  expect(answered.body.control_key).toMatch(/^[A-Za-z0-9+/]{40,80}={0,2}$/);
  expect((await cli("/api/machines/report", { body: report, token })).status).toBe(429);
  // The token is no session: no page knows it.
  expect((await cli("/machines", { method: "GET", token })).status).toBe(307);

  await page.goto("/machines");
  // A report doesn't rename its machine: it keeps the name the person approved.
  const laptop = card(page, "laptop");
  await expect(laptop.getByText("reporting", { exact: true })).toBeVisible();
  await expect(laptop.getByText("2 builders at work")).toBeVisible();
  await expect(laptop.getByText(/just now from 198\.51\.100\.7/)).toBeVisible();
  await expect(page.getByRole("heading", { name: "renamed" })).toHaveCount(0);

  // a6g disconnect app: the machine unlinks itself with its token, and the token is done.
  expect((await cli("/api/machines/self", { method: "DELETE", token })).status).toBe(204);
  expect((await cli("/api/machines/self", { method: "DELETE", token })).status).toBe(401);
  await page.goto("/machines");
  await expect(card(page, "laptop")).toHaveCount(0);
});

test("a code asked for from elsewhere must be typed; linking again replaces only with the old token; a refused code links nothing", async () => {
  const { page } = admin;
  const { accounts } = await databases();
  // From another address: a warning, and the code must be typed, right, to approve it.
  const desk = await cli("/api/machines/link", { form: { ...CLIENT, name: "desk" }, ip: "203.0.113.50" });
  await page.goto(String(desk.body["verification_uri_complete"]).replace(state().baseURL, ""));
  await page.getByRole("button", { name: "Look it up" }).click();
  await expect(page.getByText("This code was asked for from 203.0.113.50, not from the address you're on.")).toBeVisible();
  await page.getByRole("button", { name: "Link desk to my account" }).click();
  await expect(page.getByText("Type the code your terminal shows, to approve a machine that asked from another address.")).toBeVisible();
  // (Each answer comes back before the next try: the form empties its fields as an answer comes.)
  await expect(page.getByRole("button", { name: "Link desk to my account" })).toBeEnabled();
  await page.getByLabel("Type the code your terminal shows, to approve it").fill("BBBB-BBBB");
  await page.getByRole("button", { name: "Link desk to my account" }).click();
  await expect(page.getByText("Type the code your terminal shows, to approve a machine that asked from another address.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Link desk to my account" })).toBeEnabled();
  await page.getByLabel("Type the code your terminal shows, to approve it").fill(String(desk.body["user_code"]).toLowerCase());
  await page.getByRole("button", { name: "Link desk to my account" }).click();
  await expect(page.getByText("desk is linked to your account.")).toBeVisible();
  await page.waitForTimeout(5_000);
  const first = String((await poll(desk.body["device_code"])).body["access_token"]);
  expect((await accounts.collection("audit").findOne({ action: "machine.linked", target: "desk" }))?.["detail"]).toMatch(
    /another address than the person's/
  );

  // Linked again with its old token: the new link replaces it, and the old token is done.
  const second = await linkMachine(page, "desk", { ip: "203.0.113.50", token: first });
  expect(await accounts.collection("machines").countDocuments({ name: "desk" })).toBe(1);
  expect((await cli("/api/machines/report", { body: reportOf("desk"), token: first })).status).toBe(401);
  // Linked again without it (as a stranger's machine named after it would be): a second desk, not a replacement.
  await linkMachine(page, "desk", { ip: "203.0.113.50" });
  expect(await accounts.collection("machines").countDocuments({ name: "desk" })).toBe(2);
  expect((await cli("/api/machines/report", { body: reportOf("desk"), token: second })).status).toBe(200);
  await page.goto("/machines");
  for (const _ of [1, 2]) {
    await card(page, "desk").first().getByRole("button", { name: "Unlink desk" }).click();
    await expect(page.getByText("desk is unlinked")).toBeVisible();
  }
  expect((await cli("/api/machines/report", { body: reportOf("desk"), token: second })).status).toBe(401);

  // Refused: the CLI is told, and nothing is linked.
  const spare = await cli("/api/machines/link", { form: { ...CLIENT, name: "spare" } });
  await page.goto(`/machines/link?code=${String(spare.body["user_code"])}`);
  await page.getByRole("button", { name: "Look it up" }).click();
  await page.getByRole("button", { name: "Refuse" }).click();
  await expect(page.getByText("Refused: spare isn't linked")).toBeVisible();
  expect((await poll(spare.body["device_code"])).body["error"]).toBe("access_denied");
});

test("a machine's token is replaced each week; the old one used after the new one ends the link", async () => {
  const { accounts } = await databases();
  const old = state().studioToken;
  await later("studio", { rotate: true });
  const rotated = await cli("/api/machines/report", { body: reportOf("studio"), token: old });
  expect(rotated.status).toBe(200);
  const next = String(rotated.body["access_token"]);
  expect(next).toMatch(/^a6gm_/);
  // A CLI that missed the answer still has the old one, for a day: it gets another (the one it missed, used later, would
  // end the link: tests/integration/machines.test.ts).
  await later("studio");
  const again = await cli("/api/machines/report", { body: reportOf("studio"), token: old });
  expect(again.status).toBe(200);
  const newest = String(again.body["access_token"]);
  expect(newest).not.toBe(next);
  await later("studio");
  expect((await cli("/api/machines/report", { body: reportOf("studio"), token: newest })).status).toBe(200);
  // Once the newest has been used, the old one is a copy someone kept: the link ends, and it's audited.
  await later("studio");
  expect((await cli("/api/machines/report", { body: reportOf("studio"), token: old })).status).toBe(401);
  expect(await accounts.collection("machines").countDocuments({ name: "studio" })).toBe(0);
  expect((await cli("/api/machines/report", { body: reportOf("studio"), token: newest })).status).toBe(401);
  expect((await accounts.collection("audit").findOne({ action: "machine.unlinked", target: "studio" }))?.["detail"]).toMatch(/a replaced token was used/);
});

test("nobody finds a code by guessing, contributors link nothing, and an address gets only a few codes", async () => {
  const { page } = member;
  const waiting = await cli("/api/machines/link", { form: { ...CLIENT, name: "guessed" }, ip: "198.51.100.88" });
  // Every look counts, right or wrong, and nothing clears the count: then not even the right code shows.
  await page.goto("/machines/link");
  for (let n = 0; n < 10; n++) {
    await page.getByLabel("Code", { exact: true }).fill(`BBBB-BBB${"BCDFGHJKLM"[n] ?? "B"}`);
    await page.getByRole("button", { name: "Look it up" }).click();
    if (await page.getByText(/looks at codes in 15 minutes/).isVisible()) break;
  }
  await page.getByLabel("Code", { exact: true }).fill(String(waiting.body["user_code"]));
  await page.getByRole("button", { name: "Look it up" }).click();
  await expect(page.getByText("That's 10 looks at codes in 15 minutes: wait, then try again.")).toBeVisible();
  await expect(page.getByRole("button", { name: /Link guessed/ })).toHaveCount(0);

  await contributor.page.goto("/machines/link");
  await expect(contributor.page.getByText("Only a team's members and admins link machines")).toBeVisible();

  // An address asks for five codes in 15 minutes; a request that isn't the CLI's, or names no machine, gets none.
  const statuses: number[] = [];
  for (let n = 0; n < 6; n++) statuses.push((await cli("/api/machines/link", { form: { ...CLIENT, name: `box-${n}` }, ip: "198.51.100.77" })).status);
  expect(statuses).toEqual([200, 200, 200, 200, 200, 429]);
  expect((await cli("/api/machines/link", { form: { name: "laptop" }, ip: "198.51.100.78" })).status).toBe(401);
  expect((await cli("/api/machines/link", { form: { ...CLIENT, name: "../etc" }, ip: "198.51.100.78" })).status).toBe(400);

  // Each is in the audit log, a made-up token too (once per address).
  const events = await (
    await databases()
  ).accounts
    .collection("audit")
    .find({ action: { $regex: "^machine\\." } })
    .toArray();
  expect(events.map((e) => `${String(e["action"])} ${String(e["outcome"])} ${String(e["target"] ?? "")}`)).toEqual(
    expect.arrayContaining([
      "machine.linked ok laptop",
      "machine.token ok laptop",
      "machine.unlinked ok laptop",
      "machine.linked ok desk",
      "machine.refused ok spare",
      "machine.unlinked ok studio",
      "machine.refused-token refused ",
      "machine.linked failed ",
    ])
  );
});

test("a member follows the work on the board, and suggests a task, which goes to triage as theirs", async () => {
  const { page } = member;
  await page.goto("/t/shop/board");
  const building = lane(page, "Building");
  await expect(building.getByRole("link", { name: "Save the card for next time" })).toBeVisible();
  await expect(building.getByText("builder on studio")).toBeVisible();
  await expect(building.getByText(/lease \d+ min left/)).toBeVisible();
  // The team's own work says which role added it.
  await expect(building.getByText(/^by the planner/)).toBeVisible();
  await expect(lane(page, "Approved").getByRole("link", { name: "Totals round the wrong way" })).toBeVisible();
  // A member suggests; only an admin adds. Shop is the only team they're on, so there's nothing to switch to.
  await expect(page.getByRole("link", { name: "Add a task" })).toHaveCount(0);
  await expect(page.getByText("Switch team")).toHaveCount(0);

  await page.getByRole("link", { name: "Suggest a task" }).click();
  await expect(page.getByRole("heading", { name: "Suggest a task" })).toBeVisible();
  await expect(page.getByRole("combobox", { name: /^Journey/ })).toHaveCount(0);
  // How bad it is, asked only of a bug or a UX problem.
  await expect(page.getByLabel(/How bad/)).toHaveCount(0);
  await page.getByLabel("Kind").selectOption("ux");
  await expect(page.getByLabel("How bad it is")).toBeVisible();
  await page.getByLabel("Title").fill("Search orders by email");
  await page.getByLabel("Kind").selectOption("feature");
  await page.getByLabel("What's needed, and why").fill("Support looks up a customer's orders by email several times a day.");
  await page.getByRole("button", { name: "Suggest the task" }).click();
  await expect(page.getByRole("status")).toContainText("The planner triages it.");
  await expect(page.getByRole("heading", { name: "Search orders by email" })).toBeVisible();
  await expect(page.getByText(/^suggested by you/)).toBeVisible();
  // A task's page is the board's.
  await expect(page.getByRole("link", { name: "Board", exact: true })).toHaveAttribute("aria-current", "page");
  await expect(page.getByText("added as triage, from the web app by you")).toBeVisible();

  // In triage, by "stakeholder", from their stakeholder record: an id, never a name (Article 8).
  const { graph, accounts } = await databases();
  const userId = String((await accounts.collection("user").findOne({ email: state().member }))?._id);
  const stakeholder = await graph.collection("stakeholders").findOne({ team: "shop", userId });
  const suggested = await graph.collection("tasks").findOne({ team: "shop", title: "Search orders by email" });
  expect(suggested).toMatchObject({ status: "triage", kind: "feature", by: "stakeholder", from: stakeholder?.id, approval: null });
  expect(JSON.stringify(suggested)).not.toMatch(/Morgan|member@example\.com/);
  // On the board, as theirs.
  await page.goto("/t/shop/board");
  const card = lane(page, "Triage").getByRole("listitem").filter({ hasText: "Search orders by email" });
  await expect(card.getByText(/^suggested by you/)).toBeVisible();

  // A suggestion whose form was changed to say it's approved, under a journey, after other work, is still only a
  // suggestion.
  await page.goto("/t/shop/add");
  await page.locator("main form").evaluate((form) => {
    for (const [name, value] of [
      ["approved", "yes"],
      ["parent", "1"],
      ["after", "2"],
    ]) {
      const input = document.createElement("input");
      input.type = "hidden";
      input.name = name ?? "";
      input.value = value ?? "";
      form.appendChild(input);
    }
  });
  await page.getByLabel("Title").fill("Free shipping, approved");
  await page.getByLabel("What's needed, and why").fill("Every order should ship free from now on, please.");
  await page.getByRole("button", { name: "Suggest the task" }).click();
  await expect(page.getByRole("status")).toContainText("The planner triages it.");
  expect(await graph.collection("tasks").findOne({ team: "shop", title: "Free shipping, approved" })).toMatchObject({
    status: "triage",
    approval: null,
    parent: null,
    after: [],
  });
  memberSession = await member.context.storageState();
  await member.context.close();
});

test("a team says which repository it works on: under its name on Teams, linked in its fold and its heading", async () => {
  const { page } = admin;
  await page.goto("/");
  const shop = page.locator("details#shop");
  await expect(shop.locator("summary .team-repo")).toHaveText("acme/storefront");
  await shop.evaluate((row) => ((row as HTMLDetailsElement).open = true));
  await expect(shop.getByRole("link", { name: "acme/storefront" })).toHaveAttribute("href", "https://github.com/acme/storefront");
  await expect(shop.locator("dd .team-repo")).toHaveText("acme/storefront on main");
  // A team that published none (an older factory, or no remote) shows nothing for it.
  await expect(page.locator("details#blog .team-repo")).toHaveCount(0);
  await page.goto("/t/shop");
  const heading = page.locator(".team-head");
  await expect(heading.getByRole("link", { name: "acme/storefront" })).toHaveAttribute("href", "https://github.com/acme/storefront");
  await expect(heading.locator(".team-repo")).toHaveText("acme/storefront on main");
});

test("the admin approves one proposal with a note and rejects another with a reason", async ({ browser }) => {
  // A second sign-in, with a backup code this time.
  const fresh = await newPage(browser);
  await signInAsAdmin(fresh.page, { backupCode: state().admin.backupCodes[0] ?? "" });
  await fresh.context.close();

  const { page } = admin;
  const { approve, reject } = state().proposals;
  await page.goto("/t/shop/proposals");
  await expect(page.getByRole("heading", { name: "Yours to approve" })).toBeVisible();

  // Each proposal leads with its ask, its facts in a grey line under its title; its score is a line of its figures
  // beside "Show the case", which opens the bars that say what each figure means with the rest of the case.
  const card = page.locator(`#task-${approve}`);
  await expect(card.locator(".about > .headline")).toHaveText("Let support send a customer their orders as a spreadsheet?");
  await expect(card.locator(".facts-line")).toContainText("size S, people asked for it");
  await expect(card.locator("details.scores .score-line")).toContainText("pain 2");
  await expect(card.getByText("support, for refunds")).toBeHidden();
  await card.locator("details.scores > summary").click();
  const bars = card.getByRole("list", { name: "Score by dimension, 0 to 3" });
  await expect(bars.getByRole("listitem")).toHaveCount(8);
  await expect(bars.getByRole("listitem").first()).toHaveText(/^pain\s*2 of 3:\s*a job done badly today$/);
  await expect(bars.locator(".steps i.on")).toHaveCount(11);
  await expect(card.getByText("support, for refunds")).toBeVisible();
  // One scored before headlines has its title alone, as it had.
  await expect(page.locator(`#task-${reject} .about > .headline`)).toHaveCount(0);
  await expect(page.locator(`#task-${reject}`).getByRole("link", { name: "Dark mode for receipts" })).toBeVisible();

  await page
    .getByLabel("Note (optional)")
    .and(page.locator(`#approve-${approve}`))
    .fill("Ship it before the holidays");
  // It leaves the page the moment it's sent, while the server works on behind it, and never comes back into sight.
  const slow = await holdActions(page, "/t/shop/proposals", "slow");
  const cameBack = await watchLeaving(page, `#task-${approve}`);
  await page.getByRole("button", { name: `Approve #${approve}` }).click();
  await expect(card).toBeHidden({ timeout: 500 });
  // The keyboard goes with the page: to the heading of a proposal still in sight, not back to the top.
  await expect(page.locator("li.to-decide:not([hidden]) h3:focus")).toHaveCount(1);
  await expect(page.getByRole("status")).toContainText(`#${approve} approved.`);
  await expect(card).toHaveCount(0);
  expect(await cameBack()).toBe(false);
  await slow();

  // Rejecting takes a reason, so its field opens once it's chosen.
  await page.locator(`#task-${reject}`).getByText("Reject…", { exact: true }).click();
  await page.locator(`#reject-${reject}`).fill("Not this quarter");
  // A send that never reaches the server brings it back as it was, with the key in focus to try again.
  const drop = await holdActions(page, "/t/shop/proposals", "drop");
  await page.getByRole("button", { name: `Reject #${reject}` }).click();
  await expect(page.locator(".toast.error")).toContainText(`#${reject}: That didn't reach the server.`);
  await expect(page.getByRole("button", { name: `Reject #${reject}` })).toBeFocused();
  await expect(page.locator(`#reject-${reject}`)).toHaveValue("Not this quarter");
  await drop();
  await page.getByRole("button", { name: `Reject #${reject}` }).click();
  await expect(page.getByRole("status")).toContainText(`#${reject} rejected.`);

  // Exactly what a6g task approve and reject write, as the operator.
  const { graph } = await databases();
  const approved = await graph.collection("tasks").findOne({ _id: `shop:${approve}` as never });
  expect(approved).toMatchObject({ status: "approved", approval: { by: "operator", note: "Ship it before the holidays" } });
  expect(approved?.history.at(-1)).toMatchObject({
    by: "operator",
    from: "proposed",
    to: "approved",
    what: "proposed → approved: Ship it before the holidays",
  });
  const rejected = await graph.collection("tasks").findOne({ _id: `shop:${reject}` as never });
  expect(rejected).toMatchObject({ status: "rejected", approval: null });
  expect(rejected?.notes.at(-1)).toMatchObject({ by: "operator", text: "Not this quarter" });

  // A decision the move table refuses comes back in its words.
  await page.goto("/t/shop/proposals");
  await expect(page.getByRole("button", { name: `Approve #${approve}` })).toHaveCount(0);
});

test("the admin sees what waits on them and answers a question with one of its options, as the operator", async () => {
  const { page } = admin;
  const { question } = state().asks;
  // On Teams, the row's figure goes to them, and leaves the row as it was.
  await page.goto("/");
  const shop = page.locator("details#shop");
  const open = await shop.evaluate((row) => (row as HTMLDetailsElement).open);
  const figure = shop.locator("summary a", { hasText: "2 waiting on you" });
  await expect(figure).toHaveAttribute("href", "/t/shop/inbox");
  // Beside Decisions, how many of them are the admin's to decide: the question is one, until it's answered (below).
  const decisions = shop.locator(".shortcuts a", { hasText: "Decisions" });
  const yours = async (): Promise<number> => Number(/^Decisions(?: \((\d+) yours\))?$/.exec((await decisions.textContent()) ?? "")?.[1] ?? 0);
  const before = await yours();
  expect(before).toBeGreaterThan(1);
  await figure.click();
  await expect(page).toHaveURL(/\/t\/shop\/inbox$/);
  await page.goBack();
  await expect(page.locator("details#shop")).toHaveJSProperty("open", open);
  await page.goto("/t/shop/proposals");
  await expect(page.getByRole("region", { name: /^Escalated to you/ }).locator(`#task-${question}`)).toBeVisible();
  await expect(page.getByText("None of these waits on you.")).toHaveCount(0);
  await page.goto("/t/shop");
  // Every page says how much waits; the overview asks for an answer.
  await expect(page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: /Waiting on you/ })).toContainText("2");
  await expect(page.getByText("2 things are waiting on you.")).toBeVisible();

  // Stopped (as a6g pause would, from the terminal), the team asks nothing of the operator until it's resumed: the
  // header and the Teams page leave its questions out, and Waiting on you still lists them, not counted. Written
  // straight to the store and taken out after, so the story's own pause, and its audit, come later as they did.
  const held = (await databases()).graph.collection("controls");
  const nav = page.getByRole("navigation", { name: "Main" });
  const stop = { ...pauseControl([], "shop", { scope: "now", by: "operator" }), id: "k900", version: 1 };
  const resume = { ...resumeControl("shop", "operator"), id: "k901", version: 1 };
  await held.insertOne({ _id: "shop:k900", ...stop } as never);
  try {
    await page.goto("/inbox");
    const lede = page.locator("p.lede");
    await expect(lede).toContainText("Nothing is waiting on you.");
    await expect(lede).toContainText("2 more on teams you've paused or stopped");
    const paused = page.locator("section#team-shop.team-inbox > .head");
    await expect(paused).toContainText("2 waiting");
    await expect(paused).toContainText("paused");
    await expect(paused).toContainText("not counted while it's paused");
    // The header's count is streamed in after the page: once it's all here, there's none.
    await page.waitForLoadState("networkidle");
    await expect(nav.getByRole("link", { name: "Waiting on you", exact: true })).toBeVisible();
    await page.goto("/");
    await expect(page.getByRole("link", { name: "See what's waiting" })).toHaveCount(0);
    await expect(page.locator("details#shop summary a", { hasText: "2 waiting on you" })).toBeVisible();
    // Resumed, they count again.
    await held.insertOne({ _id: "shop:k901", ...resume } as never);
    await page.goto("/t/shop");
    await expect(nav.getByRole("link", { name: /Waiting on you/ })).toContainText("2");
    await expect(page.getByText("2 things are waiting on you.")).toBeVisible();
  } finally {
    await held.deleteMany({ _id: { $in: ["shop:k900", "shop:k901"] } } as never);
  }

  await page.getByRole("link", { name: "Answer them" }).click();
  await expect(page).toHaveURL(/\/t\/shop\/inbox$/);
  await expect(page.getByRole("navigation", { name: "Team" }).getByRole("link", { name: /Waiting on you/ })).toHaveAttribute("aria-current", "page");

  // Read from the top down: the title first; the facts in a grey line; why it's the operator's; the options, the
  // team's recommendation on the one it picks, its reason under that option's name and nowhere else; and under it
  // all More detail.
  const item = page.locator(`#task-${question}`);
  await expect(item.locator("> *").first()).toHaveText("Q: who sees a customer's past orders?");
  await expect(item.getByRole("heading", { name: "Q: who sees a customer's past orders?" })).toBeVisible();
  await expect(item.locator(".why-you")).toHaveText("Why you: Who sees an order is the operator's");
  await expect(item.getByRole("radio")).toHaveCount(4);
  const recommended = item.locator(".option", { hasText: "(b) open them to signed-in customers" });
  await expect(recommended.locator(".because")).toHaveText("Team recommends: Behind the same sign-in as checkout.");
  await expect(item.locator(".recommended")).toHaveCount(1);
  await expect(item.getByText("open them to signed-in customers")).toHaveCount(1);
  await expect(item.getByText("Behind the same sign-in as checkout.")).toHaveCount(1);
  await expect(item.locator(".ask-meta").first()).toContainText(`#${question} research`);
  await expect(item.getByText("Customers can't see their past orders.")).toBeHidden();
  // No council weighed this one: its options carry no score and no council's mark.
  await expect(item.locator(".confidence")).toHaveCount(0);
  await expect(item.getByRole("button", { name: /^How the council weighed/ })).toHaveCount(0);
  // More detail says what it holds before it's opened, and opens in layers.
  await expect(item.getByText("More detail")).toBeVisible();
  await expect(item.locator("details.layer > summary .inside")).toHaveText("the task's brief");
  await item.getByText("More detail").click();
  await expect(item.getByText("Customers can't see their past orders.")).toBeVisible();
  // The title above is the task's own, and it's in no journey: More detail doesn't name the task again, only who asked.
  await expect(item.locator(".task-line")).toHaveText("Asked by the planner");
  // A research question has nothing to approve: answer it, or reject it.
  await item.getByText(`Or skip the question: reject #${question}`).click();
  await expect(item.getByRole("button", { name: `Approve #${question}` })).toHaveCount(0);
  await expect(item.getByRole("button", { name: `Reject #${question}` })).toBeVisible();
  // Something else needs words; an option doesn't. Beside lettered options it's only the way out: they say yes and no.
  await item.getByRole("radio", { name: "Something else: I'll say what" }).check();
  await expect(item.getByLabel("Your answer", { exact: true })).toHaveAttribute("required", "");
  await item.getByRole("radio", { name: /^\(b\) open them to signed-in customers/ }).check();
  // Words beside an option are a line to open.
  await expect(item.getByLabel("Anything to add (optional)")).toHaveCount(0);
  await item.getByRole("button", { name: "Add a note" }).click();
  await item.getByLabel("Anything to add (optional)").fill("Show the totals too.");
  // A send that never reaches the server brings it back, the answer as it was chosen and the key in focus.
  const asking = page.locator(`li.waiting#task-${question}`);
  const drop = await holdActions(page, "/t/shop/inbox", "drop");
  await item.getByRole("button", { name: `Send the answer on #${question}` }).click();
  await expect(page.locator(".toast.error")).toContainText(`#${question}: That didn't reach the server.`);
  await expect(asking).toBeVisible();
  await expect(item.getByRole("button", { name: `Send the answer on #${question}` })).toBeFocused();
  await expect(item.getByRole("radio", { name: /^\(b\) open them to signed-in customers/ })).toBeChecked();
  await expect(item.getByLabel("Anything to add (optional)")).toHaveValue("Show the totals too.");
  await drop();
  // The question leaves the moment it's sent, and comes back only as answered, below.
  const slow = await holdActions(page, "/t/shop/inbox", "slow");
  const cameBack = await watchLeaving(page, `li.waiting#task-${question}`);
  await item.getByRole("button", { name: `Send the answer on #${question}` }).click();
  await expect(asking).toBeHidden({ timeout: 500 });
  // The keyboard goes to the next item's title: the blocked work, below it.
  await expect(page.locator(`#task-${state().asks.blocked} h3`)).toBeFocused();
  await expect(page.getByRole("status")).toContainText(`Answer sent on #${question}.`);
  await expect(asking).toHaveCount(0);
  expect(await cameBack()).toBe(false);
  await slow();

  // It waits on the planner now, not on the admin: folded under what still waits.
  const answered = page.locator("details.answered-fold");
  await expect(answered.getByRole("heading", { name: "Answered, with the planner" })).toBeVisible();
  await expect(answered.getByText("Show the totals too.")).toBeHidden();
  await answered.getByText("Answered, with the planner").click();
  await expect(answered.getByText("Show the totals too.")).toBeVisible();
  await expect(answered.getByText("sent", { exact: true })).toBeVisible();
  await expect(page.locator(`li.waiting#task-${question}`)).toHaveCount(0);
  await expect(page.getByRole("navigation", { name: "Team" }).getByRole("link", { name: /Waiting on you/ })).toContainText("1");

  // Decisions says the same: answered, no longer escalated to them, and not counted as theirs on Teams.
  const { graph, accounts } = await databases();
  await page.goto("/t/shop/proposals");
  await expect(page.getByRole("region", { name: /^Answered, with the planner/ }).locator(`#task-${question}`)).toBeVisible();
  await expect(page.getByRole("heading", { name: /^Escalated to you/ })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: /^Yours to approve/ })).toBeVisible();
  await page.goto("/");
  expect(await yours()).toBe(before - 1);
  // Where the team's approver settles the proposals, none of them is the admin's, and both pages say so.
  const shopTeam = graph.collection("teams");
  const approval = (await shopTeam.findOne({ _id: "shop" as never }))?.approval;
  await shopTeam.updateOne({ _id: "shop" as never }, { $set: { approval: { ...approval, mode: "full", stakeholders: "screened" } } });
  try {
    await page.goto("/t/shop/proposals");
    await expect(page.getByRole("region", { name: /^With the approver/ }).locator(`#task-${state().proposals.untouched}`)).toBeVisible();
    await expect(page.getByRole("heading", { name: /^Yours to approve/ })).toHaveCount(0);
    await expect(page.getByText("None of these waits on you.")).toBeVisible();
    await page.goto("/");
    await expect(decisions).toHaveText("Decisions");
  } finally {
    await shopTeam.updateOne({ _id: "shop" as never }, { $set: { approval } });
  }

  // In the graph: the operator's note, marked as the answer, and the task where it was, for the planner to move on.
  const task = (await graph.collection("tasks").findOne({ _id: `shop:${question}` as never })) as unknown as Task;
  expect(task).toMatchObject({ status: "question" });
  expect(task.notes.at(-1)).toMatchObject({ by: "operator", kind: "answer", text: "(b) open them to signed-in customers.\n\nShow the totals too." });
  // The recommended option with a condition added is the operator's own answer, not the recommendation as it stood.
  expect(task.notes.at(-1)).not.toHaveProperty("took");
  expect(task.history.at(-1)).toMatchObject({ by: "operator", what: "answered: (b) open them to signed-in customers. Show the totals too." });
  // What the lead's watchdog passes to the planner.
  expect(answersMessage(answersSince([task], "2000-01-01T00:00:00.000Z"))).toContain(
    `1. #${question} "Q: who sees a customer's past orders?" (question): (b)`
  );
  await expect
    .poll(() => accounts.collection("audit").findOne({ action: "task.answered", outcome: "ok" }))
    .toMatchObject({ team: "shop", target: `#${question} Q: who sees a customer's past orders?` });
});

test("the admin approves blocked work again from the inbox, and comes back to it", async () => {
  const { page } = admin;
  const { blocked } = state().asks;
  await page.goto("/inbox");
  await expect(page.getByRole("heading", { name: "Waiting on you", level: 1 })).toBeVisible();
  await expect(page.getByText("1 waiting for your answer.")).toBeVisible();
  const item = page.locator(`#task-${blocked}`);
  // The decision in a line, marked blocked under it; what the team recommends, and why it's the operator's; then yes or no.
  await expect(item.getByRole("heading", { name: "Add the carrier's key so customers in Canada can order?", exact: true })).toBeVisible();
  await expect(item.locator(".ask-meta > .chip.warn")).toHaveText("blocked");
  await expect(item.locator(".why-you")).toHaveText("Why you: Needs the carrier's API key");
  // The title asks, so the answer is a yes or a no; the recommendation is what the yes agrees to, said under it once.
  const yes = item.locator("label.recommended-choice");
  await expect(yes.locator(".says > b")).toHaveText("Yes");
  await expect(yes.locator(".because")).toHaveText("Team recommends: Add the key to the vault, then approve it again");
  await expect(item.getByText("Add the key to the vault, then approve it again")).toHaveCount(1);
  await expect(item.getByRole("radio", { name: "No, or something else" })).toBeVisible();
  // What makes it pressing leads the grey line, a chip; which task and how long it has waited follow.
  await expect(item.locator(".ask-meta").first()).toContainText(`blocked#${blocked} feature`);
  await item.getByText("More detail").click();
  await item.getByText(`Or skip the question: approve or reject #${blocked}`).click();
  await item.locator(`#approve-${blocked}`).fill("The key is in the vault now");
  await item.getByRole("button", { name: `Approve again #${blocked}` }).click();
  // Decided in place: the page stays, refreshed, and says so in a toast.
  await expect(page.getByRole("status")).toContainText(`#${blocked} approved.`);
  await expect(page).toHaveURL(/\/inbox$/);
  await expect(page.getByText("Nothing is waiting on you.")).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Waiting on you", exact: true })).toBeVisible();
  const { graph } = await databases();
  expect(await graph.collection("tasks").findOne({ _id: `shop:${blocked}` as never })).toMatchObject({
    status: "approved",
    approval: { by: "operator", note: "The key is in the vault now" },
  });
});

test("only an admin sees what waits on the operator", async ({ browser }) => {
  const { context, page } = await newPage(browser, { storageState: memberSession });
  await page.goto("/t/shop");
  await expect(page.getByRole("navigation", { name: "Team" }).getByRole("link", { name: /Waiting on you/ })).toHaveCount(0);
  await expect(page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: /Waiting on you/ })).toHaveCount(0);
  for (const path of ["/t/shop/inbox", "/inbox"]) {
    const response = await page.goto(path);
    expect(response?.status(), path).toBe(404);
  }
  await context.close();
});

test("the admin chooses what they're emailed, and a test email shows it reaches them", async () => {
  const { page } = admin;
  await page.goto("/account");
  await page.getByRole("link", { name: "Change what we email you" }).click();
  await expect(page.getByRole("heading", { name: "Notifications", level: 1 })).toBeVisible();
  await expect(page.getByText("These are the defaults for an admin")).toBeVisible();
  await expect(page.getByRole("group", { name: /^Questions for you/ }).getByRole("radio", { name: "At once" })).toBeChecked();
  await expect(page.getByRole("group", { name: /^Work merged/ }).getByRole("radio", { name: "In the daily digest" })).toBeChecked();
  // What the team decided in their place and flagged: in the digest, until they say otherwise.
  await expect(page.getByRole("group", { name: /^Decided for you/ }).getByRole("radio", { name: "In the daily digest" })).toBeChecked();
  // This admin wants no email about merges, and their digest at 7 in Toronto.
  await page
    .getByRole("group", { name: /^Work merged/ })
    .getByText("Don't email")
    .click();
  await page.getByRole("combobox", { name: /^At/ }).selectOption("7");
  await page.getByRole("combobox", { name: /^Time zone/ }).selectOption("America/Toronto");
  await page.getByRole("button", { name: "Save notifications" }).click();
  await expect(page.getByRole("status")).toContainText("Saved.");
  await expect(page.getByRole("group", { name: /^Work merged/ }).getByRole("radio", { name: "Don't email" })).toBeChecked();
  const { accounts } = await databases();
  const user = await accounts.collection("user").findOne({ email: state().admin.email });
  expect(await accounts.collection("notification_prefs").findOne({ _id: String(user?._id) as never })).toMatchObject({
    digestHour: 7,
    timeZone: "America/Toronto",
    reminder: true,
    muted: [],
    modes: { question: "now", blocked: "digest", merged: "off" },
  });
  expect((await accounts.collection("notification_prefs").findOne({ _id: String(user?._id) as never }))?.modes).toMatchObject({ decided: "digest" });

  const seen = mailsTo(state().admin.email).length;
  await page.getByRole("button", { name: "Send me a test email" }).click();
  await expect(page.getByRole("status")).toContainText("Test email sent to your sign-in address.");
  expect(await nextLink(state().admin.email, seen)).toBe(`${state().baseURL}/account/notifications`);
});

test("the notifier emails the admin a new question at once, once, and never the member", async () => {
  // The server's notifier is off in these tests: they run it here, as the server would every minute.
  const { notifyOnce } = await import("../../server/notifier.ts");
  const { storeFor } = await import("../../server/factory.ts");
  const sent: string[] = [];
  const info = console.info;
  console.info = (...args: unknown[]) => void sent.push(args.join(" "));
  try {
    // The first look at a team is no news, whatever happened before it.
    await notifyOnce();
    const mails = () => sent.filter((line) => line.startsWith("[mail]") && line.includes("[Shop]"));
    expect(mails()).toEqual([]);

    const shop = storeFor("shop");
    const asked = await shop.tasks.create(
      newTask({ team: "shop", title: "Q: refunds by card or credit?", kind: "research", status: "proposed", by: "planner" })
    );
    await update(shop.tasks, asked.id, (t) =>
      withEvent({ ...t, status: "question" }, "planner", "proposed → question: money is the operator's", { from: "proposed", to: "question" })
    );
    await notifyOnce();
    expect(mails()).toEqual([
      `[mail] to=${state().admin.email} subject="[Shop] Question for you: #${asked.id} Q: refunds by card or credit?" link=${state().baseURL}/t/shop/inbox#task-${asked.id}`,
    ]);
    // Read again, it isn't news again.
    await notifyOnce();
    expect(mails()).toHaveLength(1);
    expect(mails().some((line) => line.includes(state().member))).toBe(false);
  } finally {
    console.info = info;
  }
});

test("the notifier emails a Mac going quiet and coming back, a budget nearly spent, and a project that didn't start, each to whom it concerns", async () => {
  // The server's notifier is off in these tests: they run it here, as the server would every minute. The test before
  // this one has had it look at everything once, so what follows is news.
  const { notifyOnce } = await import("../../server/notifier.ts");
  const { storeFor, stakeholderOf } = await import("../../server/factory.ts");
  const { accounts, graph } = await databases();
  const sent: string[] = [];
  const info = console.info;
  console.info = (...args: unknown[]) => void sent.push(args.join(" "));
  const mails = (subject: string) => sent.filter((line) => line.startsWith("[mail]") && line.includes(subject));
  const at = (minutes: number) => new Date(Date.now() - minutes * 60_000);
  try {
    // The operator's attic, a worker of Shop: it reports, then says nothing for 40 minutes.
    const attic = await accounts.collection("machines").findOne({ name: "attic" });
    await accounts.collection("machines").updateOne({ name: "attic" }, { $set: { at: at(1) } });
    await notifyOnce();
    expect(mails("attic")).toEqual([]);
    await accounts.collection("machines").updateOne({ name: "attic" }, { $set: { at: at(40) } });
    await notifyOnce();
    expect(mails("attic")).toEqual([
      `[mail] to=${state().admin.email} subject="[Macs] attic went quiet" link=${state().baseURL}/machines#${String(attic?._id)}`,
    ]);
    // Once per silence, and never to someone who doesn't see the machine.
    await notifyOnce();
    expect(mails("attic")).toHaveLength(1);
    // Back: once.
    await accounts.collection("machines").updateOne({ name: "attic" }, { $set: { at: at(0) } });
    await notifyOnce();
    await notifyOnce();
    expect(mails("attic").slice(1)).toEqual([
      `[mail] to=${state().admin.email} subject="[Macs] attic is back" link=${state().baseURL}/machines#${String(attic?._id)}`,
    ]);
    expect(sent.some((line) => line.includes("attic") && line.includes(state().member))).toBe(false);

    // Shop's lead warns that four fifths of the day's budget is spent: the admin hears, as they set it; the member doesn't.
    await storeFor("shop").controls.create(
      warningControl("shop", "The team has spent $40.00 of the $50 a day budget (API-equivalent).", "budget-daily:2026-12-19-50")
    );
    await notifyOnce();
    expect(mails("Budget:")).toEqual([
      `[mail] to=${state().admin.email} subject="[Shop] Budget: the team has spent $40.00 of the $50 a day budget (API-equivalent)" link=${state().baseURL}/t/shop/settings#budget`,
    ]);

    // A project the admin asked for stops on its Mac: the admin who asked hears why.
    const user = await accounts.collection("user").findOne({ email: state().admin.email });
    const asker = await stakeholderOf("halted", { userId: String(user?._id), name: "Ada", email: state().admin.email }, "operator");
    const ask = {
      machine: String(attic?._id),
      machineName: "attic",
      title: "Halted shop",
      repo: { create: "halted" },
      goal: "A shop.",
      technical: true,
      limits: null,
      use: [],
    };
    const asked = await storeFor("halted").controls.create(startControl("halted", `web:${asker.id}`, ask));
    await notifyOnce();
    await storeFor("halted").controls.create(
      startingControl("halted", "attic", {
        of: asked.id,
        step: "failed",
        stoppedAt: "setup",
        problem: "the setup agent stopped",
        fix: "look at its thread",
        command: null,
      })
    );
    await notifyOnce();
    expect(mails("Halted shop")).toEqual([
      `[mail] to=${state().admin.email} subject="[halted] Couldn't start Halted shop" link=${state().baseURL}/#start-halted`,
    ]);
    // Nothing of these is left for the tests after this one: Shop's controls as they were (its next is still k1), and
    // no ask to start Halted shop.
    await graph.collection("controls").deleteMany({ $or: [{ team: "shop", kind: "warning" }, { team: "halted" }] });
    await graph.collection("stakeholders").deleteMany({ team: "halted" });
    await graph.collection("counters").updateOne({ _id: "shop:controls" as never }, { $inc: { seq: -1 } });
    await graph.collection("counters").deleteMany({ _id: { $in: ["halted:controls", "halted:stakeholders"] as never[] } });
  } finally {
    console.info = info;
  }
});

test("a contributor calling an admin's server action directly is refused, and nothing changes", async () => {
  const { untouched } = state().proposals;
  const decide = await actionIdOn(admin.page, "/t/shop/proposals");
  const invite = await actionIdOn(admin.page, "/admin/people");
  const { graph, accounts } = await databases();
  const before = await graph.collection("tasks").findOne({ _id: `shop:${untouched}` as never });

  const response = await contributor.page.request.post("/t/shop/proposals", {
    multipart: { [decide]: "", team: "shop", id: untouched, decision: "approve", text: "sneaky" },
    headers: { origin: state().baseURL },
    maxRedirects: 0,
  });
  await expect.poll(() => refusalOf("task.decided")).toContain("You can't do that here.");
  const after = await graph.collection("tasks").findOne({ _id: `shop:${untouched}` as never });
  expect(after).toMatchObject({ status: "proposed", approval: null, version: before?.version });

  const invited = await contributor.page.request.post("/admin/people", {
    multipart: { [invite]: "", email: "mallory@example.com", name: "Mallory", team: "shop", role: "member", label: "" },
    headers: { origin: state().baseURL },
    maxRedirects: 0,
  });
  await expect.poll(() => refusalOf("person.invited")).toContain("You can't do that here.");
  expect(await accounts.collection("user").findOne({ email: "mallory@example.com" })).toBeNull();
});

test("the admin adds a proposal, and a task approved under a journey after another", async () => {
  const { page } = admin;
  const { graph } = await databases();
  const journey = await graph.collection("tasks").findOne({ team: "shop", title: "Checkout" });
  const paid = await graph.collection("tasks").findOne({ team: "shop", title: "Pay by card" });

  await page.goto("/t/shop/add");
  await expect(page.getByRole("heading", { name: "Add a task" })).toBeVisible();
  await page.getByLabel("Title").fill("A receipt by email");
  await page.getByLabel("Description").fill("Send the receipt once the payment goes through.");
  await page.getByRole("button", { name: "Add the task" }).click();
  await expect(page.getByRole("status")).toContainText("added, proposed.");
  // Added as the operator, and by whom: the admin's own stakeholder record, as on their requests.
  const adminStakeholder = await graph.collection("stakeholders").findOne({ team: "shop", email: state().admin.email });
  expect(adminStakeholder).toMatchObject({ role: "operator" });
  const receipt = await graph.collection("tasks").findOne({ team: "shop", title: "A receipt by email" });
  expect(receipt).toMatchObject({ status: "proposed", by: "operator", from: adminStakeholder?.id, approval: null });
  expect(receipt?.history[0]).toMatchObject({ by: "operator", what: `added as proposed, from the web app by stakeholder ${adminStakeholder?.id}` });

  await page.goto("/t/shop/add");
  await page.getByLabel("Title").fill("Refund from the order page");
  await page.getByRole("combobox", { name: /^Journey/ }).selectOption({ label: `#${journey?.id} Checkout` });
  await page.getByLabel("Comes after (task numbers)").fill(`#${paid?.id}, 999`);
  await page.getByLabel(/Approve it now/).check();
  await page.getByRole("button", { name: "Add the task" }).click();
  await expect(page.locator("main").getByRole("alert")).toContainText("There's no task #999 on this team.");
  // What was typed is still there.
  await expect(page.getByLabel("Title")).toHaveValue("Refund from the order page");
  await page.getByLabel("Comes after (task numbers)").fill(`#${paid?.id}`);
  // Approved as it's added, it goes straight to the builders, at once: no code is asked.
  await page.getByLabel(/Approve it now/).check();
  await page.getByRole("button", { name: "Add the task" }).click();
  await expect(page.getByRole("status")).toContainText("added, approved.");
  await expect(page.getByRole("region", { name: "Where it stands" }).getByRole("link", { name: `#${journey?.id} Checkout` })).toBeVisible();
  await expect(page.getByRole("region", { name: "Where it stands" }).getByRole("link", { name: `#${paid?.id} Pay by card` })).toBeVisible();
  // Exactly what a6g task add --approved writes, as the operator.
  expect(await graph.collection("tasks").findOne({ team: "shop", title: "Refund from the order page" })).toMatchObject({
    status: "approved",
    by: "operator",
    parent: journey?.id,
    after: [paid?.id],
    approval: { by: "operator", note: "added approved by the operator" },
  });
  await page.goto("/t/shop/board");
  const refund = lane(page, "Approved").getByRole("listitem").filter({ hasText: "Refund from the order page" });
  // Their own, to them.
  await expect(refund.getByText(/^added by you/)).toBeVisible();
  await expect(refund.getByText("in Checkout")).toBeVisible();

  // To an admin, who asked for work is a name.
  await expect(
    page
      .getByRole("listitem")
      .filter({ hasText: "Export orders as CSV" })
      .getByText(/^requested by Grace Hopper/)
  ).toBeVisible();
  // The member's suggestion, as the admin sees it: by name, in its history too.
  const suggestion = lane(page, "Triage").getByRole("listitem").filter({ hasText: "Search orders by email" });
  await expect(suggestion.getByText(/^suggested by Morgan Member/)).toBeVisible();
  await suggestion.getByRole("link", { name: "Search orders by email" }).click();
  await expect(page.getByText("suggested by Morgan Member <member@example.com> (sales)")).toBeVisible();
  await expect(page.getByText("added as triage, from the web app by Morgan Member")).toBeVisible();

  // A proposal's page leads to where it's decided.
  const receiptId = String(receipt?.id);
  await page.goto(`/t/shop/tasks/${receiptId}`);
  await page.getByRole("link", { name: `Decide on #${receiptId}` }).click();
  await expect(page).toHaveURL(new RegExp(`/t/shop/proposals#task-${receiptId}$`));
  await expect(page.getByRole("button", { name: `Approve #${receiptId}` })).toBeVisible();

  // Triage waits for the planner, but an admin can decide one that can't wait.
  await page.goto("/t/shop/proposals");
  await expect(page.getByRole("heading", { name: /^In triage/ })).toBeVisible();
  const triaged = String((await graph.collection("tasks").findOne({ team: "shop", title: "Search orders by email" }))?.id);
  await page.locator(`#task-${triaged}`).getByText("Reject…", { exact: true }).click();
  await expect(page.getByRole("button", { name: `Reject #${triaged}` })).toBeVisible();
  await page.goto(`/t/shop/tasks/${triaged}`);
  await expect(page.getByRole("link", { name: `Decide on #${triaged}` })).toBeVisible();

  // Everything done, and what was turned down, on request.
  await page.goto("/t/shop/board");
  await lane(page, "Done").getByRole("link", { name: "show them" }).click();
  await expect(page).toHaveURL(/\/t\/shop\/board\?done=all$/);
  await expect(lane(page, "Rejected").getByRole("link", { name: "Dark mode for receipts" })).toBeVisible();
});

test("on a phone the graph is a list in order: a journey's steps, its decisions and what they led to, the operator's own work tagged", async ({
  browser,
}) => {
  const { context, page } = await newPage(browser, { storageState: await admin.context.storageState() });
  const { graph } = await databases();
  // Work the operator gave the team, in the checkout journey.
  await graph.collection("tasks").insertOne({
    _id: "shop:960" as never,
    ...newTask({ team: "shop", by: "operator", title: "Gift wrap at checkout", kind: "feature", status: "approved", parent: "1" }),
    id: "960",
    version: 1,
  });
  try {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/t/shop/graph");
    const list = page.locator(".graph-steps");
    await expect(list).toBeVisible();
    // No drawing too small to read.
    await expect(page.locator(".level-graph")).toHaveCount(0);
    const checkout = list.getByRole("region", { name: "Journey #1" });
    await expect(checkout.getByRole("link", { name: "#2 Pay by card" })).toBeVisible();
    await expect(checkout.locator(".step-item.k-decision")).toContainText("about #2");
    await expect(checkout.locator(".step-item").filter({ hasText: "Gift wrap at checkout" }).locator(".you-tag")).toHaveText("You");
    // The journey asked for, and the way back to all of them.
    await page.goto("/t/shop/graph?at=1");
    await expect(list.getByRole("region", { name: "Not in a journey" })).toHaveCount(0);
    await list.getByRole("link", { name: "← All journeys" }).click();
    await expect(page).toHaveURL(/\/t\/shop\/graph$/);
    await expect(list.getByRole("region", { name: "Not in a journey" })).toBeVisible();
    // The overview's drawing is the same list there.
    await page.goto("/t/shop");
    await expect(page.locator(".graph-steps")).toBeVisible();
    await expect(page.getByRole("img", { name: /^The task graph/ })).toBeHidden();
  } finally {
    await graph.collection("tasks").deleteOne({ _id: "shop:960" as never });
    await context.close();
  }
});

test("a contributor neither sees the work nor adds to it, by page or by calling the action", async () => {
  const { page } = contributor;
  for (const path of ["/t/shop/board", "/t/shop/graph", "/t/shop/add", "/t/shop/tasks/1"]) {
    await page.goto(path);
    await expect(page.getByRole("heading", { name: "Not found" }), path).toBeVisible();
  }
  await page.goto("/t/shop");
  await expect(page.getByRole("link", { name: "Board", exact: true })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Graph", exact: true })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Suggest a task" })).toHaveCount(0);
  // The add form's own fields, as the admin's page has them, posted as a browser without scripts would post them: the
  // admin's adds a task, the contributor's adds nothing.
  await admin.page.goto("/t/shop/add");
  const hidden = await admin.page
    .locator("main form input[type=hidden]")
    .evaluateAll((inputs) => inputs.map((input) => [(input as HTMLInputElement).name, (input as HTMLInputElement).value]));
  const post = (as: Page, title: string) =>
    as.request.post("/t/shop/add", {
      multipart: { ...Object.fromEntries(hidden), team: "shop", title, kind: "feature", body: "This should reach the graph only from an admin." },
      headers: { origin: state().baseURL },
    });
  await post(admin.page, "An admin's task, posted");
  await post(page, "Sneaky task");
  const { graph } = await databases();
  expect(await graph.collection("tasks").findOne({ team: "shop", title: "An admin's task, posted" })).toMatchObject({
    status: "proposed",
    by: "operator",
  });
  expect(await graph.collection("tasks").findOne({ team: "shop", title: "Sneaky task" })).toBeNull();
});

// Controls oldest first, by the number in their ids: as text, k10 sorts before k9.
const inOrder = (controls: Control[]): Control[] => controls.sort((a, b) => Number(a.id.slice(1)) - Number(b.id.slice(1)));

test("the admin pauses the team after the work under way, reads where it stands, and resumes it with feedback", async () => {
  const { page } = admin;
  const { graph, accounts } = await databases();
  const controls = async (): Promise<Control[]> =>
    inOrder((await graph.collection("controls").find({ team: "shop" }).toArray()).map(({ _id, ...c }) => c as unknown as Control));
  const tasks = async (): Promise<Task[]> =>
    (await graph.collection("tasks").find({ team: "shop" }).toArray()).map(({ _id, ...t }) => t as unknown as Task);
  // The lead's watchdog isn't running here: the test reports what it would, from the same functions.
  const report = (status: Record<string, unknown>) =>
    graph
      .collection("teams")
      .updateOne({ _id: "shop" as never }, { $set: { status: { members: {}, planner: "running", at: new Date().toISOString(), ...status } } });
  const panel = page.getByRole("region", { name: "Controls" });
  const head = page.locator(".team-head");
  const pausing = page.getByRole("dialog", { name: "Pause Shop" });

  await page.goto("/t/shop");
  // Beside the team's name, on every one of its pages; the pause's choices open over the page, not in it.
  await expect(head.getByRole("button", { name: "Stop", exact: true })).toBeVisible();
  await expect(pausing).toBeHidden();
  await head.getByRole("button", { name: "Pause…" }).click();
  await expect(pausing.getByText("After the work under way")).toBeVisible();
  // Over a page read further down: the dialog lies over it, and the pause leaves it where it was.
  await page.evaluate(() => window.scrollTo(0, 300));
  const scrolled = await page.evaluate(() => window.scrollY);
  expect(scrolled).toBeGreaterThan(0);
  await pausing.getByLabel("Note (optional, for the record and the report)").fill("Let me check the board");
  await pausing.getByRole("button", { name: "Pause", exact: true }).click();
  // Done at once, said in a toast, and the page stays where it was.
  await expect(page.getByRole("status")).toContainText("Asked to pause after the work under way");
  await expect(pausing).toBeHidden();
  // Within a line or so: the browser keeps what's in view where it was as the header above it changes.
  expect(Math.abs((await page.evaluate(() => window.scrollY)) - scrolled)).toBeLessThan(40);
  await expect(panel.getByText("waiting for the team's Mac")).toBeVisible();
  // The header offers Resume from the moment it's asked, and a stop at once while it waits for the work.
  await expect(head.getByRole("button", { name: "Resume" })).toBeVisible();
  await expect(head.getByRole("button", { name: "Stop now" })).toBeVisible();
  const [pause] = await controls();
  const building = (await tasks()).filter((t) => t.status === "building").map((t) => t.id);
  expect(pause).toMatchObject({ kind: "pause", scope: "tasks", tasks: building, note: "Let me check the board", by: expect.stringMatching(/^web:s\d+$/) });

  // The watchdog applies it: pausing, with what's left.
  const hold = holdOf(await controls());
  if (!hold) throw new Error("no hold");
  await report({ state: "pausing", hold: { ...hold, settledAt: null, left: [`#${building[0]} being built`], stuck: [], report: null } });
  await page.reload();
  await expect(panel.getByText(/Pausing after the work under way/)).toBeVisible();
  await expect(panel.getByText(`#${building[0]} being built`)).toBeVisible();
  await expect(panel.getByText("waiting for the team's Mac")).toHaveCount(0);

  // It settles: paused, and the report says where the team stands.
  const settledAt = new Date().toISOString();
  await report({ state: "paused", hold: { ...hold, settledAt, left: [], stuck: [], report: holdReport(hold, await tasks(), []) } });
  await page.reload();
  await expect(panel.getByText("Where the team stands")).toBeVisible();
  await expect(panel.locator("pre.report")).toContainText("Paused after the work under way");
  await expect(panel.locator("pre.report")).toContainText('("Let me check the board")');

  // Resumed with feedback for the planner, from ⋯.
  await head.locator("summary[aria-label='More for Shop']").click();
  await head.getByRole("button", { name: "Resume with a note…" }).click();
  const resuming = page.getByRole("dialog", { name: "Resume Shop" });
  await resuming.getByLabel("Feedback for the planner").fill("Looks right. Carry on with checkout.");
  await resuming.getByRole("button", { name: "Resume" }).click();
  await expect(page.getByRole("status")).toContainText("Asked to resume");
  await expect(head.getByRole("button", { name: "Stop", exact: true })).toBeVisible();
  expect((await controls()).map((c) => [c.kind, c.note])).toEqual([
    ["pause", "Let me check the board"],
    ["resume", "Looks right. Carry on with checkout."],
  ]);
  const audit = async () =>
    (
      await accounts
        .collection("audit")
        .find({ team: "shop", action: { $in: ["team.paused", "team.resumed"] } })
        .sort({ at: 1 })
        .toArray()
    ).map((e) => [e.action, e.outcome]);
  await expect.poll(audit).toEqual([
    ["team.paused", "ok"],
    ["team.resumed", "ok"],
  ]);

  // A contributor posting the same action is refused, and nothing is recorded.
  // Read as the page loads: React drops the fields a browser without scripts posts once it hydrates.
  await page.goto("/t/shop");
  const action = await head.locator('input[name^="$ACTION_ID_"]').first().getAttribute("name");
  const refused = await contributor.page.request.post("/t/shop", {
    multipart: { [action ?? ""]: "", team: "shop", kind: "pause", scope: "now", code: "123456" },
    headers: { origin: state().baseURL },
    maxRedirects: 0,
  });
  await expect.poll(() => refusalOf("team.paused")).toContain("You can't do that here.");
  expect(await controls()).toHaveLength(2);
  await report({ state: "active", hold: null });
});

test("the admin stops a team until its usage limit resets, reads when that is, and takes it back under ⋯", async () => {
  const { page } = admin;
  const { graph } = await databases();
  const controls = async (): Promise<Control[]> =>
    inOrder((await graph.collection("controls").find({ team: "shop" }).toArray()).map(({ _id, ...c }) => c as unknown as Control));
  // The lead's watchdog isn't running here: the test reports what it would.
  const report = (status: Record<string, unknown>) =>
    graph
      .collection("teams")
      .updateOne({ _id: "shop" as never }, { $set: { status: { members: {}, planner: "running", at: new Date().toISOString(), ...status } } });
  const panel = page.getByRole("region", { name: "Controls" });
  const head = page.locator(".team-head");
  const more = head.locator("summary[aria-label='More for Shop']");
  const pausing = page.getByRole("dialog", { name: "Pause Shop" });
  const tick = pausing.getByLabel(/Resume by itself when its usage limit resets/);

  // A Mac whose factory version can't end a pause at the reset isn't offered it.
  await report({ state: "active", hold: null });
  await page.goto("/t/shop");
  await head.getByRole("button", { name: "Pause…" }).click();
  await expect(pausing.getByText("After the work under way")).toBeVisible();
  await expect(tick).toHaveCount(0);
  await pausing.getByRole("button", { name: "Cancel" }).click();

  // One that can: ticked in the dialog, here with a stop now.
  await report({ state: "active", hold: null, untilReset: true });
  await page.reload();
  await head.getByRole("button", { name: "Pause…" }).click();
  await pausing.getByLabel(/^Now:/).check();
  await tick.check();
  await pausing.getByRole("button", { name: "Pause", exact: true }).click();
  await expect(page.getByRole("status")).toContainText("Asked to stop, until its usage limit resets.");
  expect((await controls()).at(-1)).toMatchObject({ kind: "pause", scope: "now", until: "reset" });
  const hold = holdOf(await controls());
  if (!hold) throw new Error("no hold");
  expect(hold.until).toBe("reset");

  // Its Mac says when, and which limit: the panel reads it in the reader's own time.
  const at = new Date(Date.now() + 3 * 3_600_000).toISOString();
  const reset = { at, why: "default has used its week", guess: false, found: new Date().toISOString() };
  const paused = (fields: Record<string, unknown>) =>
    report({ state: "paused", untilReset: true, hold: { ...hold, settledAt: hold.since, left: [], stuck: [], report: null, ...fields } });
  await paused({ reset });
  await page.reload();
  await expect(
    panel.getByText(/It resumes by itself .* when its usage limit resets \(default has used its week\)\. Resume it to start sooner\./)
  ).toBeVisible();
  await expect(panel.locator(`time[datetime="${at}"]`)).toBeVisible();
  await expect(panel.getByText("Work stays stopped until you resume it.")).toHaveCount(0);

  // Taken back under ⋯: it stays paused until it's resumed.
  await more.click();
  await head.getByRole("button", { name: "Keep it paused until I resume it" }).click();
  await expect(page.getByRole("status")).toContainText("Asked to stop.");
  expect(holdOf(await controls())?.until).toBeUndefined();
  await paused({ until: null });
  await page.reload();
  await expect(panel.getByText("Work stays stopped until you resume it.")).toBeVisible();
  // And asked of a team stopped already, the same way.
  await more.click();
  await head.getByRole("button", { name: "Resume when its usage limit resets" }).click();
  await expect(page.getByRole("status")).toContainText("Asked to stop, until its usage limit resets.");
  expect(holdOf(await controls())?.until).toBe("reset");
  await expect(panel.getByText("Asked to pause now, until its usage limit resets").first()).toBeAttached();

  await head.getByRole("button", { name: "Resume" }).click();
  await expect(page.getByRole("status")).toContainText("Asked to resume");
  await report({ state: "active", hold: null });
});

test("the admin restarts a team's planner from ⋯ and deletes the team, each at once, said in a toast", async () => {
  const { page } = admin;
  const { graph, accounts } = await databases();
  const blog = async (): Promise<Control[]> =>
    (await graph.collection("controls").find({ team: "blog" }).sort({ at: 1 }).toArray()).map(({ _id, ...c }) => c as unknown as Control);
  const before = new Set((await blog()).map((c) => c.id));
  const reported = (await graph.collection("teams").findOne({ _id: "blog" as never }))?.status ?? null;
  const head = page.locator(".team-head");
  const more = head.locator("summary[aria-label='More for Blog']");
  try {
    await page.goto("/t/blog");
    await more.click();
    await head.getByRole("button", { name: "Restart the planner" }).click();
    await expect(page.getByRole("status")).toContainText("Asked to restart the planner.");
    const [rotate] = (await blog()).filter((c) => c.kind === "action");
    expect(rotate).toMatchObject({ action: "rotate", by: expect.stringMatching(/^web:s\d+$/) });
    // Asked once: it isn't offered again until its Mac says how it went.
    await more.click();
    await expect(head.getByRole("button", { name: "Restart the planner (asked)" })).toBeDisabled();
    await page.keyboard.press("Escape");
    // Its Mac's word on it, as a6g act writes it, on the overview.
    const word = actedControl("blog", "attic", { of: rotate?.id ?? "", outcome: "done", said: "The planner restarted on a fresh thread (mcp:new)." });
    await graph.collection("controls").insertOne({ _id: "blog:k950" as never, ...word, id: "k950", version: 1 });
    await page.reload();
    const panel = page.getByRole("region", { name: "Controls" });
    await expect(panel).toContainText("Asked to restart the planner");
    await expect(panel).toContainText("The planner restarted on a fresh thread (mcp:new).");

    // Deleting asks for the team's name, typed, and a code; a wrong name keeps the dialog open as it was.
    await more.click();
    await head.getByRole("button", { name: "Delete the team…" }).click();
    const deleting = page.getByRole("dialog", { name: "Delete Blog" });
    await deleting.getByLabel(/Type blog to confirm/).fill("blgo");
    await deleting.getByLabel("Code from your authenticator").fill("123456");
    await deleting.getByRole("button", { name: "Delete the team" }).click();
    await expect(page.locator(".toast.error")).toContainText("Type the team's name, blog, to delete it.");
    await expect(deleting).toBeVisible();
    await deleting.getByLabel(/Type blog to confirm/).fill("blog");
    await deleting.getByLabel("Code from your authenticator").fill(await freshCode(page, state().admin.totpURI));
    await deleting.getByRole("button", { name: "Delete the team" }).click();
    await expect(page.getByRole("status")).toContainText("Deleted from the site, and stopped.");
    await expect(page.locator(".notice.off-site")).toContainText("Taken off the site");
    await expect(head.getByRole("button", { name: "Stop", exact: true })).toHaveCount(0);
    const asked = (await blog()).filter((c) => !before.has(c.id) && c.id !== "k950").map((c) => [c.kind, c.action ?? c.scope]);
    expect(asked).toEqual([
      ["action", "rotate"],
      ["pause", "now"],
      ["action", "unregister"],
    ]);
    await expect.poll(() => accounts.collection("audit").findOne({ team: "blog", action: "team.unregister", outcome: "ok" })).toBeTruthy();
    // Off Teams at once, whatever its Mac reports in the minute before it takes it off.
    await graph.collection("teams").updateOne({ _id: "blog" as never }, { $set: { "status.at": new Date(Date.now() + 1000).toISOString() } });
    await page.goto("/");
    await expect(page.locator("details#blog")).toHaveCount(0);

    // Put back from its Settings, as a6g register on its Mac would.
    await page.goto("/t/blog/settings");
    await page.getByRole("region", { name: "On the site" }).getByRole("button", { name: "Put it back on the site" }).click();
    await expect(page.getByRole("status")).toContainText("Back on the site");
    await page.goto("/");
    await expect(page.locator("details#blog")).toHaveCount(1);
  } finally {
    const made = (await blog()).filter((c) => !before.has(c.id)).map((c) => `blog:${c.id}`);
    await graph.collection("controls").deleteMany({ _id: { $in: made as never[] } });
    await graph.collection("teams").updateOne({ _id: "blog" as never }, { $set: { status: reported } });
  }
});

test("the admin sees what the team spent: today, this week and in all against the budget, each day, and the costliest work", async () => {
  const { page } = admin;
  const { graph } = await databases();
  const day = (ago: number) => new Date(Date.now() - ago * 86_400_000).toLocaleDateString("sv-SE");
  const tasks = (await graph.collection("tasks").find({ team: "shop" }).toArray()) as unknown as Task[];
  const journey = tasks.find((t) => t.kind === "journey");
  const child = tasks.find((t) => t.parent === journey?.id);
  const row = (role: string, task: string | null, cost: number) => ({
    role,
    model: "claude-opus-5-5",
    task,
    requests: 3,
    input: 1,
    output: 1,
    cacheRead: 1,
    cacheWrite: 1,
    cost,
    unpriced: 0,
  });
  const usage = [
    { day: day(9), machine: "studio", rows: [row("planner", null, 4.5)] },
    { day: day(1), machine: "studio", rows: [row("builder", child?.id ?? null, 12.25), row("planner", null, 3)] },
    { day: day(0), machine: "studio", rows: [row("builder", child?.id ?? null, 6)] },
    { day: day(0), machine: "worker", rows: [row("reviewer", child?.id ?? null, 2)] },
  ];
  for (const u of usage)
    await graph
      .collection("usage")
      .updateOne({ _id: `shop:${u.day}:${u.machine}` as never }, { $set: { team: "shop", updatedAt: new Date().toISOString(), ...u } }, { upsert: true });
  await graph.collection("controls").insertOne({
    _id: "shop:k900" as never,
    team: "shop",
    id: "k900",
    version: 1,
    kind: "budget",
    by: "operator",
    at: new Date().toISOString(),
    note: "",
    scope: null,
    tasks: [],
    journeys: [],
    limits: { daily: 10, weekly: null, total: 100, since: new Date(Date.now() - 30 * 86_400_000).toISOString() },
  });
  await graph.collection("teams").updateOne(
    { _id: "shop" as never },
    {
      $set: {
        "status.spend": {
          day: day(0),
          today: 8,
          week: 21.25,
          total: 27.75,
          since: day(30),
          unpriced: 0,
          at: new Date().toISOString(),
          subscriptionWeek: 1000,
          subscriptions: [{ account: "default", percent: 52, resetsAt: new Date(Date.now() + 3 * 86_400_000).toISOString() }],
        },
      },
    }
  );

  await page.goto("/t/shop");
  // Status says how far the subscription is through its week: 52% used, three days before it resets, lasts the week.
  const status = page.getByRole("region", { name: "Status" });
  await expect(status.getByText(/Your subscription: 52% of its week used, resets in 2d 23h/)).toBeVisible();
  await expect(status.getByText("at this pace it lasts the week")).toBeVisible();
  // A week that would run out before it resets says so in the same line, in words: a chip that long wrapped in two.
  const paced = (percent: number, days: number) =>
    graph
      .collection("teams")
      .updateOne(
        { _id: "shop" as never },
        { $set: { "status.spend.subscriptions": [{ account: "default", percent, resetsAt: new Date(Date.now() + days * 86_400_000).toISOString() }] } }
      );
  await paced(82, 5);
  await page.reload();
  await expect(status.locator(".week-pace .runs-out")).toHaveText(/at this pace, used up in \d+h \d+m/);
  await expect(status.locator(".week-pace .chip")).toHaveCount(0);
  await paced(52, 3);
  await page.reload();
  await expect(status.getByText("at this pace it lasts the week")).toBeVisible();
  await expect(status.getByRole("link", { name: "The budget →" })).toHaveAttribute("href", "/t/shop/settings#budget");
  const panel = page.getByRole("region", { name: "Spend" });
  await expect(panel.getByRole("link", { name: "Change the budget →" })).toHaveAttribute("href", "/t/shop/settings#budget");
  const tiles = panel.locator(".tiles li");
  await expect(tiles.nth(0)).toContainText("Today$8.00");
  await expect(tiles.nth(0)).toContainText("of $10 a day · near the budget");
  await expect(tiles.nth(1)).toContainText("This week$21");
  // With the subscription measured ($1,000 a week here), each figure's share of it, and what its own report says.
  await expect(tiles.nth(1)).toContainText("2.1% of a subscription's week");
  await expect(panel.getByText(/Your subscription: 52% of this week used/)).toBeVisible();
  await expect(panel.getByText(/one subscription's week is about \$1,000 API-equivalent/)).toBeVisible();
  const since = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(`${day(30)}T12:00:00Z`));
  await expect(tiles.nth(2)).toContainText(`Since ${since}$28`);
  await expect(panel.locator(".chart .columns li")).toHaveCount(14);
  await expect(panel.locator(".chart")).toContainText("daily budget $10");
  // The tallest day is labelled; each day's value is in its tooltip and the table.
  await expect(panel.locator(".chart .value")).toHaveText("$15");
  await panel.getByText("Each day, as a table").click();
  await expect(panel.locator("table.figures tbody tr")).toHaveCount(14);
  await expect(panel.locator("table.figures tbody tr").last()).toContainText("$8.00");
  await expect(panel.locator(".ranked").first()).toContainText(`#${journey?.id} ${journey?.title}`);
  await expect(panel.locator(".ranked").first().locator("li").first()).toContainText("$20");
  await panel.locator(".chart .columns li").nth(12).focus();
  await expect(panel.locator(".chart .columns li").nth(12).locator(".tip")).toBeVisible();
  await panel.screenshot({ path: "test-results/spend-panel.png" });

  await graph.collection("controls").deleteOne({ _id: "shop:k900" as never });
});

test("the admin sets the budget with a code on Settings; a limit left blank is none", async () => {
  const { page } = admin;
  const { graph, accounts } = await databases();
  await page.goto("/t/shop");
  await page.getByRole("region", { name: "Spend" }).getByRole("link", { name: "Set a budget →" }).click();
  await expect(page).toHaveURL(/\/t\/shop\/settings#budget$/);
  const panel = page.getByRole("region", { name: "Budget" });
  await panel.getByLabel("A day", { exact: true }).fill("12");
  await panel.getByLabel("In all", { exact: true }).fill("$300");
  await panel.getByLabel(/start it again when the next one starts/).check();
  await panel.getByLabel("Code from your authenticator").fill(await freshCode(page, state().admin.totpURI));
  await panel.getByRole("button", { name: "Set the budget" }).click();
  await expect(page.getByRole("status")).toContainText("The budget is $12 a day, none a week, $300 in all.");
  const budget = await graph.collection("controls").findOne({ team: "shop", kind: "budget" }, { sort: { at: -1 } });
  expect(budget).toMatchObject({ by: expect.stringMatching(/^web:s\d+$/), limits: { daily: 12, weekly: null, total: 300, autoResume: true } });
  await expect
    .poll(() => accounts.collection("audit").findOne({ team: "shop", action: "team.budget", outcome: "ok" }))
    .toMatchObject({
      detail: "$12 a day, none a week, $300 in all",
    });
  // The tiles measure against it at once.
  await expect(panel.locator(".tiles li").first()).toContainText("of $12 a day");

  // As a share of a subscription's week, over 100% too: one and a half subscriptions' worth in all.
  await panel.getByLabel(/Percent of a subscription's week/).check();
  await panel.getByLabel("A day", { exact: true }).fill("");
  await panel.getByLabel("A week", { exact: true }).fill("60");
  await panel.getByLabel("In all", { exact: true }).fill("150%");
  await panel.getByLabel("Code from your authenticator").fill(await freshCode(page, state().admin.totpURI));
  await panel.getByRole("button", { name: "Change the budget" }).click();
  await expect(page.getByRole("status")).toContainText("The budget is none a day, 60% a week, 150% in all of a subscription's week.");
  const shares = await graph.collection("controls").findOne({ team: "shop", kind: "budget" }, { sort: { at: -1 } });
  expect(shares).toMatchObject({ limits: { daily: null, weekly: 60, total: 150, unit: "subscription" } });
  // 21.25 of a $1,000 week is 2.1% of 60%; 27.75 is 2.8% of 150%.
  await expect(panel.locator(".tiles li").nth(1)).toContainText("2.1%");
  await expect(panel.locator(".tiles li").nth(1)).toContainText("of 60% a week");
  await expect(panel.locator(".tiles li").nth(2)).toContainText("of 150% in all");

  // When spending that goes nowhere is stopped: a task after $35, the team never.
  await panel.getByLabel("A task, after").fill("35");
  await panel.getByLabel("The team, after").fill("0");
  await panel.getByLabel("Code from your authenticator").fill(await freshCode(page, state().admin.totpURI));
  await panel.getByRole("button", { name: "Change the budget" }).click();
  await expect(page.getByRole("status")).toContainText("spending that goes nowhere stops a task after $35 and pauses the team after no amount (off)");
  const loops = await graph.collection("controls").findOne({ team: "shop", kind: "budget" }, { sort: { at: -1 } });
  expect(loops).toMatchObject({ limits: { weekly: 60, total: 150, loops: { task: 35, team: null } } });
  await expect(panel.getByLabel("A task, after")).toHaveValue("35");
  await expect(panel.getByLabel("The team, after")).toHaveValue("0");
  await graph.collection("controls").deleteMany({ team: "shop", kind: "budget" });
});

test("where the team's dollars went: by member, each folded to what it was for; the costliest tasks; what had no task, by reason", async () => {
  const { page } = admin;
  const { graph } = await databases();
  const day = (ago: number) => new Date(Date.now() - ago * 86_400_000).toLocaleDateString("sv-SE");
  const tasks = (await graph.collection("tasks").find({ team: "shop" }).toArray()) as unknown as Task[];
  const journey = tasks.find((t) => t.kind === "journey");
  const child = tasks.find((t) => t.parent === journey?.id);
  const other = tasks.find((t) => t.id !== child?.id && t.kind !== "journey");
  const row = (role: string, fields: { task?: string; reason?: string; sessions?: string[] }, cost: number) => ({
    role,
    model: "claude-opus-5-5",
    task: fields.task ?? null,
    ...(fields.reason ? { reason: fields.reason } : {}),
    ...(fields.sessions ? { sessions: fields.sessions } : {}),
    requests: 2,
    input: 1,
    output: 1,
    cacheRead: 1,
    cacheWrite: 1,
    cost,
    unpriced: 0,
  });
  // Beside the days the Spend panel's test left (the builder's $18.25, the reviewer's $2 on the child, and $7.50 of the
  // planner's counted before rows said what they were for), a day counted since: each dollar a task's or a reason's.
  const id = `shop:${day(2)}:e2e-spend`;
  await graph.collection("usage").updateOne(
    { _id: id as never },
    {
      $set: {
        team: "shop",
        day: day(2),
        machine: "e2e-spend",
        updatedAt: new Date().toISOString(),
        rows: [
          row("planner", { task: child?.id ?? "", sessions: ["p1"] }, 3.25),
          row("planner", { reason: "compaction", sessions: ["p1"] }, 5),
          row("innovator", { reason: "ideas", sessions: ["i1"] }, 4),
          row("reviewer", { task: other?.id ?? "", sessions: ["r1"] }, 1.5),
        ],
      },
    },
    { upsert: true }
  );
  try {
    await page.goto("/t/shop");
    await page.getByRole("region", { name: "Spend" }).getByRole("link", { name: "Where it went →" }).click();
    await expect(page).toHaveURL(/\/t\/shop\/spend$/);
    await expect(page.getByRole("link", { name: "Last 30 days" })).toHaveAttribute("aria-current", "page");
    const total = page.getByRole("region", { name: /in the last 30 days/ });
    await expect(total.getByRole("heading")).toHaveText("$42 in the last 30 days");
    await expect(total).toContainText("On tasks $25 (60%) · With no task $9.00 (22%) · Counted before each dollar said what it was for $7.50 (18%)");

    // Every member, most first, each with its share; the members counted where every row kept its sessions.
    const members = page.getByRole("region", { name: "By member" }).locator(".spend-roles > li");
    await expect(members).toHaveCount(4);
    await expect(members.nth(0).locator("summary")).toContainText("Builder$18");
    await expect(members.nth(1).locator("summary")).toContainText("Planner$16");
    await expect(members.nth(2).locator("summary")).toContainText("Innovator$4.00");
    await expect(members.nth(2).locator("summary")).toContainText("1 member");
    await expect(members.nth(1).locator("summary")).not.toContainText("member");
    // The planner's dollars, by what they were for.
    await members.nth(1).locator("summary").click();
    const planner = members.nth(1).locator("details > ol > li");
    await expect(planner).toHaveText([`#${child?.id} ${child?.title}$3.25`, "Counted before each dollar said what it was for$7.50", "Catching up$5.00"]);

    // The costliest tasks, each with who spent on it.
    const costly = page.getByRole("region", { name: "The costliest tasks" }).locator("li");
    await expect(costly.first()).toContainText(`#${child?.id} ${child?.title}`);
    await expect(costly.first()).toContainText("Builder $18 · Planner $3.25 · Reviewer $2.00");
    await expect(costly.first().locator(".amount")).toHaveText("$24");

    // What had no task, by reason, in words.
    const reasons = page.getByRole("region", { name: "With no task" }).locator("li");
    await expect(reasons.nth(0)).toContainText("Catching up");
    await expect(reasons.nth(0)).toContainText("an agent's context filled");
    await expect(reasons.nth(0).locator(".amount")).toHaveText("$5.00");
    await expect(reasons.nth(1)).toContainText("Idea passes");
    await expect(reasons.nth(1)).toContainText("Innovator $4.00");

    // A shorter period leaves out what came before it.
    await page.getByRole("link", { name: "Last 7 days" }).click();
    await expect(page.getByRole("link", { name: "Last 7 days" })).toHaveAttribute("aria-current", "page");
    await expect(page.getByRole("region", { name: /in the last 7 days/ }).getByRole("heading")).toHaveText("$37 in the last 7 days");
    await page.screenshot({ path: "test-results/spend-page.png", fullPage: true });
  } finally {
    await graph.collection("usage").deleteOne({ _id: id as never });
  }
});

// The operator's controls of one kind on Shop, oldest first, as the store keeps them.
async function shopControls(kind: Control["kind"]): Promise<Control[]> {
  const { graph } = await databases();
  return inOrder((await graph.collection("controls").find({ team: "shop", kind }).toArray()).map(({ _id, ...c }) => c as unknown as Control));
}

test("a member reads what the team decided for the operator, and reviews none of it", async ({ browser }) => {
  const { context, page } = await newPage(browser, { storageState: memberSession });
  const { decisions } = state();
  await page.goto("/t/shop");
  const tabs = page.getByRole("navigation", { name: "Team" });
  // The same log under a name that fits who reads it, with no count of what's to review, and no agreement.
  await expect(tabs.getByRole("link", { name: /Decided for you/ })).toHaveCount(0);
  await expect(tabs.getByRole("link", { name: "Agreement" })).toHaveCount(0);
  await expect(tabs.getByRole("link", { name: "Settings" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: /^Settings for / })).toHaveCount(0);
  await expect(tabs.getByRole("link", { name: "Decision log" })).toHaveText("Decision log");
  await tabs.getByRole("link", { name: "Decision log" }).click();
  await expect(page).toHaveURL(/\/t\/shop\/decided$/);

  const flagged = page.getByRole("region", { name: /^To review/ });
  const item = flagged.locator(`#${decisions.agree}`);
  await expect(item.getByRole("heading", { name: "Do guests check out without an account?" })).toBeVisible();
  await expect(item.getByText("Yes: guests check out, and are offered an account after they pay")).toBeVisible();
  await expect(item.getByText("the direction puts a first order ahead of a sign-up")).toBeVisible();
  await expect(item.getByText("flagged", { exact: true })).toBeVisible();
  await expect(item.getByText("Require an account first")).toBeVisible();
  await expect(item.getByRole("link", { name: /Pay by card$/ })).toBeVisible();
  // Why the operator wasn't asked: the rule, and the agreement in force then (theirs to open, not a member's).
  await expect(item.getByText("balanced: high stakes with medium confidence is decided and flagged, under the default agreement")).toBeVisible();
  await expect(item.getByRole("link", { name: /agreement/ })).toHaveCount(0);
  const standing = page.getByRole("region", { name: /^On the record/ });
  await expect(standing.getByRole("heading", { name: "What does the empty cart say?" })).toBeVisible();
  await expect(standing.locator(`#${decisions.agreed}`).getByText(/^The operator agreed/)).toBeVisible();
  await expect(standing.locator(`#${decisions.agreed}`).getByText("Good call.")).toBeVisible();
  // Nothing to review with, on the page or by calling the action.
  await expect(page.getByRole("button", { name: /^(Agree with|Overturn) / })).toHaveCount(0);
  await expect(page.getByText(/^Review d\d/)).toHaveCount(0);
  const review = await actionIdOn(admin.page, "/t/shop/decided");
  const refused = await page.request.post("/t/shop/decided", {
    multipart: { [review]: "", team: "shop", id: decisions.agree, verdict: "agreed", note: "" },
    headers: { origin: state().baseURL },
    maxRedirects: 0,
  });
  await expect.poll(() => refusalOf("decision.reviewed")).toContain("You can't do that here.");
  expect(await shopControls("review")).toEqual([]);
  expect((await page.goto("/t/shop/agreement"))?.status()).toBe(404);
  expect((await page.goto("/t/shop/settings"))?.status()).toBe(404);
  await context.close();
});

test("the admin reviews what the team decided for them: agrees with one call, and overturns another with what to do instead", async () => {
  const { page } = admin;
  const { decisions } = state();
  const { graph, accounts } = await databases();
  await page.goto("/t/shop");
  const tab = page.getByRole("navigation", { name: "Team" }).getByRole("link", { name: /Decided for you/ });
  await expect(tab).toContainText("2");
  await tab.click();
  await expect(page).toHaveURL(/\/t\/shop\/decided$/);
  await expect(tab).toHaveAttribute("aria-current", "page");
  const toReview = page.getByRole("region", { name: /^To review/ });
  const standing = page.getByRole("region", { name: /^On the record/ });
  const first = toReview.locator(`#${decisions.agree}`);
  await expect(first.getByText("Why you weren't asked")).toBeVisible();
  await expect(first.getByRole("link", { name: "the default agreement" })).toHaveAttribute("href", "/t/shop/agreement");
  // What was never flagged keeps its review behind a line to open.
  await expect(standing.locator(`#${decisions.plain}`).getByRole("button", { name: `Agree with ${decisions.plain}` })).toBeHidden();

  // It leaves To review the moment it's sent, and is on the record once the server has it.
  const slowReview = await holdActions(page, "/t/shop/decided", "slow");
  await first.getByRole("button", { name: `Agree with ${decisions.agree}` }).click();
  await expect(first).toBeHidden({ timeout: 500 });
  await expect(page.getByRole("status")).toContainText(`Agreed with ${decisions.agree}.`);
  await slowReview();
  // A control, as a pause is, by the admin's stakeholder id; the app writes nothing onto the record itself.
  expect(await shopControls("review")).toMatchObject([
    { kind: "review", by: expect.stringMatching(/^web:s\d+$/), review: { decision: decisions.agree, verdict: "agreed", note: "" } },
  ]);
  expect(await graph.collection("decisions").findOne({ _id: `shop:${decisions.agree}` as never })).toMatchObject({ review: null, version: 1 });
  const agreed = standing.locator(`#${decisions.agree}`);
  await expect(agreed.getByText(/^You agreed/)).toBeVisible();
  await expect(agreed.getByText("waiting for the team's Mac")).toBeVisible();
  await expect(agreed.getByText(`Overturn ${decisions.agree} after all`)).toBeVisible();
  await expect(tab).toContainText("1");

  // An overturn says what to do instead.
  const second = toReview.locator(`#${decisions.overturn}`);
  await expect(second.getByLabel("What to do instead")).toHaveAttribute("required", "");
  await second.getByLabel("What to do instead").fill("Add euros too: the first customers are in Ireland.");
  await second.getByRole("button", { name: `Overturn ${decisions.overturn}` }).click();
  await expect(page.getByRole("status")).toContainText(`Overturned ${decisions.overturn}.`);
  const overturned = page.getByRole("region", { name: /^Overturned/ }).locator(`#${decisions.overturn}`);
  await expect(overturned.getByText("Add euros too: the first customers are in Ireland.")).toBeVisible();
  await expect(overturned.getByText("waiting for the team's Mac")).toBeVisible();
  await expect(overturned.getByRole("button")).toHaveCount(0);
  await expect(toReview).toHaveCount(0);
  await expect(tab).toHaveText("Decided for you");
  const asked = await shopControls("review");
  expect(asked.at(-1)).toMatchObject({
    review: { decision: decisions.overturn, verdict: "overturned", note: "Add euros too: the first customers are in Ireland." },
  });

  // The lead's watchdog isn't running here: the test applies the reviews as it would, with the factory's own code.
  const shop = storeOver({ db: () => graph, close: async () => {} } as unknown as MongoClientLike, {
    name: "shop",
    tasks: { store: "mongo", database: state().a6gDatabase, lead: null },
  });
  for (const control of asked) expect((await applyReview(shop, control))?.applied).toBe(true);
  await page.reload();
  await expect(agreed.getByText("waiting for the team's Mac")).toHaveCount(0);
  await expect(overturned.getByText("waiting for the team's Mac")).toHaveCount(0);
  // It's the planner's to undo, until it notes what it did.
  await expect(overturned.getByText("with the planner")).toBeVisible();
  await noteDecision(shop, decisions.overturn, { who: "planner", text: "The price list takes euros now; nothing was priced in dollars only." });
  await page.reload();
  await expect(overturned.getByText("with the planner")).toHaveCount(0);
  await expect(overturned.getByText("The price list takes euros now; nothing was priced in dollars only.")).toBeVisible();

  const audit = async () =>
    (await accounts.collection("audit").find({ team: "shop", action: "decision.reviewed" }).sort({ at: 1 }).toArray()).map((e) => [
      e.outcome,
      e.target,
      e.detail,
    ]);
  await expect.poll(audit).toEqual([
    ["refused", decisions.agree, "agreed: You can't do that here."],
    ["ok", `${decisions.agree} Do guests check out without an account?`, "agreed"],
    ["ok", `${decisions.overturn} Which currencies at launch?`, "overturned: Add euros too: the first customers are in Ireland."],
  ]);
});

test("the admin changes the working agreement at once: the level, a topic and standing instructions", async () => {
  const { page } = admin;
  const { accounts } = await databases();
  await page.goto("/t/shop/decided");
  const tabs = page.getByRole("navigation", { name: "Team" });
  await expect(tabs.getByRole("link", { name: "Agreement" })).toHaveCount(0);
  await page.getByRole("link", { name: "Settings for Shop" }).click();
  await expect(page).toHaveURL(/\/t\/shop\/settings$/);
  await expect(tabs.getByRole("link", { name: "Settings" })).toHaveAttribute("aria-current", "page");
  const row = page.getByRole("region", { name: "Working agreement" });
  await expect(row.getByText("The default: nobody has changed it.")).toBeVisible();
  await row.getByRole("link", { name: /the form that changes it/ }).click();
  await expect(page).toHaveURL(/\/t\/shop\/agreement$/);
  // Still under Settings.
  await expect(tabs.getByRole("link", { name: "Settings" })).toHaveAttribute("aria-current", "page");
  const inForce = page.getByRole("region", { name: "In force" });
  // The level by its name alone: where a6g agreement's word for it is the same, it isn't said again.
  await expect(inForce.getByText("Balanced", { exact: true })).toBeVisible();
  await expect(inForce.getByText("balanced", { exact: true })).toHaveCount(0);
  // This team has no council, so what the default leaves to one is always asked.
  await expect(inForce.getByText("Nobody has changed it: this is the default, which asks about a change of scope.")).toBeVisible();
  await expect(inForce.getByText("scope", { exact: true })).toBeVisible();
  await expect(inForce.getByText("Left to the council")).toHaveCount(0);
  // The five levels beside each other, by the kind of question: each asks about one kind fewer, the last about none.
  // (No council here, so there's no row for one that didn't agree: 4 kinds, asked at 4, 3, 2, 2 and 0 levels.)
  const levels = page.getByRole("region", { name: "What each level does with a question" });
  const reaches = levels.getByRole("table", { name: "What reaches you at each level" });
  await expect(reaches.getByRole("columnheader")).toHaveText([
    "Kind of question",
    "Ask first",
    "Balanced",
    "When unclear",
    "Only what's yours",
    "On its own",
  ]);
  await expect(reaches.getByRole("cell", { name: "asks", exact: true })).toHaveCount(11);
  // Then, folded, how a question is graded, the table in force marked: balanced asks in one case of nine, hands-off in
  // none.
  await expect(levels.getByRole("table")).toHaveCount(1);
  await levels.getByText("How a question is graded").click();
  await expect(levels.getByRole("table")).toHaveCount(4);
  await expect(levels.getByRole("table", { name: /^Balanced/ }).getByText("in force")).toBeVisible();
  await expect(levels.getByRole("table", { name: /^Balanced/ }).getByRole("cell", { name: "asks", exact: true })).toHaveCount(1);
  await expect(levels.getByRole("table", { name: /^When unclear/ }).getByRole("cell", { name: "asks", exact: true })).toHaveCount(0);
  // How the check-ins went: what the last test reviewed.
  const went = page.getByRole("region", { name: "The last 30 days" });
  await expect(went.getByRole("listitem").filter({ hasText: "Decided for you" })).toContainText("4");
  await expect(went.getByRole("listitem").filter({ hasText: "Overturned" })).toContainText("1");

  // How much the team asks is a slider of five stops, first on the page, at the one in force; under it, what that
  // stop asks.
  const asks = page.getByRole("region", { name: "How much the team asks you" });
  const slider = asks.getByRole("slider", { name: "How much the team asks you" });
  await expect(slider).toHaveValue("2");
  await expect(slider).toHaveAttribute("aria-valuetext", /^Balanced, 2 of 5: the team asks only when two options still fit/);
  const now = asks.locator(".level-now");
  await expect(now.getByRole("listitem").filter({ hasText: "Asks you" })).toHaveCount(3);
  // The keyboard moves it. At the last stop the team decides what's otherwise always the operator's, and says so.
  await slider.focus();
  await page.keyboard.press("End");
  await expect(slider).toHaveValue("5");
  await expect(now.getByText("On its own", { exact: true })).toBeVisible();
  await expect(now.getByRole("listitem").filter({ hasText: "Asks you" })).toHaveCount(0);
  await expect(
    now.getByText(/At this stop the team also decides what is otherwise always yours: questions of privacy and of its own rules\. Each one is flagged/)
  ).toBeVisible();
  await expect(now.getByText(/This team has no council, so work only you approve still comes to you\./)).toBeVisible();
  await page.keyboard.press("ArrowLeft");
  await expect(now.getByText("Only what's yours", { exact: true })).toBeVisible();
  await expect(now.getByText("This team has no council, so this stop asks what the one before it does.")).toBeVisible();
  // A stop's name is a pointer's shortcut to it.
  await asks.getByRole("button", { name: "Ask first" }).click();
  await expect(slider).toHaveValue("1");
  await expect(now.getByRole("listitem").filter({ hasText: "Asks you" })).toHaveCount(4);
  // It's set on its own, at once: nothing else about the agreement changes.
  await asks.getByRole("button", { name: "Set it" }).click();
  const moved = "level balanced → hands-on";
  await expect(page.getByRole("status")).toContainText(`The agreement changed: ${moved}.`);
  const [level] = await shopControls("agreement");
  expect(level).toMatchObject({
    kind: "agreement",
    by: expect.stringMatching(/^web:s\d+$/),
    agreement: { level: "hands-on", topics: { scope: "ask" }, notes: "" },
  });
  await expect(inForce.getByText("hands-on", { exact: true })).toBeVisible();
  await expect(inForce.getByRole("img", { name: "Stop 1 of 5" })).toBeVisible();
  await levels.locator("details.graded").evaluate((d) => ((d as HTMLDetailsElement).open = true));
  await expect(levels.getByRole("table", { name: /^Ask first/ }).getByText("in force")).toBeVisible();
  // The slider starts from where it now is, and the same again is refused.
  await expect(slider).toHaveValue("1");
  await asks.getByRole("button", { name: "Set it" }).click();
  await expect(asks.getByRole("alert")).toContainText('Nothing changed: the team is at "Ask first" already.');
  await expect(slider).toHaveValue("1");

  // The rest of the agreement has its own form, which leaves the level as the slider set it.
  const form = page.getByRole("region", { name: "Change the rest" });
  await expect(form.getByRole("slider")).toHaveCount(0);
  // A change of scope is never the planner's alone until the operator says otherwise: the form starts with it left
  // to the council, which on a team with none means always asked, as the form says.
  await expect(form.getByLabel(/^Scope/)).toHaveValue("council");
  await expect(form.getByLabel(/^Scope/).getByRole("option")).toHaveText([
    "Follows the level",
    "Always ask me",
    "Leave it to the council",
    "Never ask me",
  ]);
  await expect(form.getByText("This team has no council yet, so until it has, such a topic is always asked.")).toBeVisible();
  await form.getByLabel(/^Design/).selectOption("decide");
  await form.getByLabel(/^Standing instructions/).fill("Away until Monday: batch what can wait.");
  // What's always the operator's isn't offered.
  await expect(form.getByLabel(/^Privacy/)).toHaveCount(0);
  // It takes no code: the change is made at once.
  await expect(form.getByLabel("Code from your authenticator")).toHaveCount(0);
  await form.getByRole("button", { name: "Change the agreement" }).click();
  const changes = "design: never asked; standing instructions added";
  await expect(page.getByRole("status")).toContainText(`The agreement changed: ${changes}.`);
  const made = (await shopControls("agreement")).at(-1);
  expect(made).toMatchObject({
    kind: "agreement",
    by: expect.stringMatching(/^web:s\d+$/),
    agreement: { level: "hands-on", topics: { scope: "ask", design: "decide" }, council: ["scope"], notes: "Away until Monday: batch what can wait." },
  });
  // In force from the moment it's recorded; the planner hears once the team's Mac has it.
  await expect(inForce.getByText("hands-on", { exact: true })).toBeVisible();
  await expect(inForce.getByText("scope", { exact: true })).toBeVisible();
  await expect(inForce.getByText("design", { exact: true })).toBeVisible();
  await expect(inForce.getByText("Away until Monday: batch what can wait.")).toBeVisible();
  await expect(inForce.getByText("waiting for the team's Mac")).toBeVisible();
  const versions = page.getByRole("region", { name: /^Every version/ });
  await expect(versions.getByText(changes)).toBeVisible();
  await expect(versions.getByText(moved)).toBeVisible();
  await expect(versions.getByText("an admin, here")).toHaveCount(2);
  // The form starts from the agreement as it now is, and the same again is refused, what was chosen kept.
  await expect(form.getByLabel(/^Scope/)).toHaveValue("council");
  await form.getByRole("button", { name: "Change the agreement" }).click();
  await expect(form.getByRole("alert")).toContainText("Nothing changed");

  // The form's own fields, as a browser without scripts would post them: a contributor's change nothing.
  await page.goto("/t/shop/agreement");
  const hidden = await form
    .locator("form input[type=hidden]")
    .evaluateAll((inputs) => inputs.map((input) => [(input as HTMLInputElement).name, (input as HTMLInputElement).value]));
  await contributor.page.request.post("/t/shop/agreement", {
    multipart: { ...Object.fromEntries(hidden), team: "shop", level: "hands-off", notes: "Ask nothing.", code: "123456" },
    headers: { origin: state().baseURL },
  });
  expect(await shopControls("agreement")).toHaveLength(2);
  // Nor does the slider's form, posted the same way, for someone who may not change the agreement.
  const sliderFields = await asks
    .locator("form input[type=hidden]")
    .evaluateAll((inputs) => inputs.map((input) => [(input as HTMLInputElement).name, (input as HTMLInputElement).value]));
  await contributor.page.request.post("/t/shop/agreement", {
    multipart: { ...Object.fromEntries(sliderFields), team: "shop", step: "5" },
    headers: { origin: state().baseURL },
  });
  expect(await shopControls("agreement")).toHaveLength(2);
  // Each written once its response has gone (after()).
  const audit = async () =>
    (await accounts.collection("audit").find({ team: "shop", action: "team.agreement" }).sort({ at: 1 }).toArray()).map((e) => [
      e.outcome,
      e.target,
      e.detail,
    ]);
  await expect.poll(audit).toEqual([
    ["ok", level?.id, moved],
    ["refused", null, 'Nothing changed: the team is at "Ask first" already.'],
    ["ok", made?.id, changes],
    ["refused", null, "Nothing changed: the agreement says that already."],
    ["refused", null, "You can't do that here."],
    ["refused", null, "You can't do that here."],
  ]);
});

test("a question says which rule of the agreement made it the operator's; a team on an older factory says it reads none", async () => {
  const { page } = admin;
  const { graph } = await databases();
  const [agreement] = await shopControls("agreement");
  // As the planner raises one now: judged, and routed by the agreement in force.
  const at = new Date().toISOString();
  const asked = newTask({
    team: "shop",
    title: "Q: sell outside the two launch markets?",
    kind: "research",
    status: "question",
    by: "planner",
    ask: {
      reason: "it changes who the shop serves",
      recommendation: "not yet: one more market at a time, once the first two pay their way",
      by: "planner",
      at,
      topic: "scope",
      stakes: "medium",
      confidence: "low",
      rule: "the agreement always asks about scope",
      agreement: agreement?.id ?? null,
    },
  });
  await graph.collection("tasks").insertOne({ _id: "shop:900" as never, ...asked, id: "900", version: 1 });
  try {
    await page.goto("/t/shop/inbox");
    const item = page.locator("#task-900");
    await item.getByText("More detail").click();
    await expect(item.getByText("Asked because: the agreement always asks about scope (scope: medium stakes, low confidence).")).toBeVisible();
    await expect(item.getByRole("link", { name: "Change what the team asks you" })).toHaveAttribute("href", "/t/shop/agreement");
    // A question from before the agreement says nothing of the kind.
    await expect(page.getByText(/^Asked because/)).toHaveCount(1);
  } finally {
    await graph.collection("tasks").deleteOne({ _id: "shop:900" as never });
  }

  // Blog was published by a factory version from before the agreement: nothing to set, and no log to read.
  await page.goto("/t/blog/agreement");
  await expect(page.getByText("This team's factory version doesn't read the agreement yet")).toBeVisible();
  await expect(page.getByRole("button", { name: "Change the agreement" })).toHaveCount(0);
  await page.goto("/t/blog/decided");
  await expect(page.getByText("This team's factory version doesn't keep a decision log yet.")).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Team" }).getByRole("link", { name: "Decided for you" })).toHaveText("Decided for you");
});

test("a question its council weighed shows each option's score and what every seat made of it; a decision one settled says so", async () => {
  const { page } = admin;
  const { graph } = await databases();
  // As a6g council close raises one the council couldn't settle, and records one it could (councils.ts).
  await graph
    .collection("tasks")
    .insertOne({ _id: "shop:920" as never, ...newTask({ team: "shop", by: "planner", ...councilQuestion() }), id: "920", version: 1 });
  await graph.collection("decisions").insertOne({ _id: "shop:d920" as never, ...councilDecision("d920"), version: 1 });
  try {
    await page.goto("/t/shop/inbox");
    const item = page.locator("#task-920");
    // The question on top; the task it's on in More detail.
    await expect(item.locator("> *").first()).toHaveText("Offer free returns on every order?");
    // Its options in the order of their letters, each with the council's score, its confidence; the one it ranks first
    // is recommended, said on that option, with the reason under its name.
    const options = item.locator(".option.by-council");
    await expect(options.locator(".says > b")).toHaveText(["(a)", "(b)", "(c)", "(d)"]);
    await expect(options.locator(".confidence > b")).toHaveText(["60", "72", "35", "52"]);
    await expect(options.nth(1).locator(".recommended")).toHaveText("Team recommends:");
    await expect(options.nth(1).locator(".because")).toBeVisible();
    await expect(item.locator(".recommended")).toHaveCount(1);
    // Why it's the operator's: one sentence of the team's reason; "more" opens the whole of it in the line's place,
    // the sentence already read marked in it.
    const why = item.locator(".why-you");
    await expect(why).toContainText("Why you: Returns cost the shop about six dollars a parcel");
    await expect(why).not.toContainText("The brief says nothing about returns.");
    await why.getByRole("button", { name: "more" }).click();
    await expect(why).toContainText("The brief says nothing about returns.");
    await expect(why.locator(".read")).toHaveText(
      "Returns cost the shop about six dollars a parcel, and what checkout promises is hard to take back once customers have seen it."
    );
    await why.getByRole("button", { name: "less" }).click();
    await expect(why).not.toContainText("The brief says nothing about returns.");
    await expect(item.getByRole("button", { name: "How the council weighed (b)" })).toHaveAttribute("title", /confidence in \(b\), out of 100/);
    await expect(item.getByRole("radio")).toHaveCount(5);
    // Everything else is behind More detail, under the answer: the task, the rule that asked, what the council found.
    await expect(item.getByText(/^Asked because/)).toBeHidden();
    await item.getByText("More detail").click();
    await expect(item.getByRole("link", { name: "#920 Returns policy" })).toHaveAttribute("href", "/t/shop/tasks/920");
    await expect(
      item.getByText(
        "Asked because: balanced: high stakes with low confidence is asked, and the council didn't agree (3 seats (operator, skeptic, business) ranked (b) first; 2 seats (user, experience) ranked (a) first) (product: high stakes, low confidence)."
      )
    ).toBeVisible();
    await item.getByText("Less detail").click();
    await expect(item.getByText(/^Asked because/)).toBeHidden();

    // The council's mark beside an option opens what each seat made of it, under the option.
    const mark = item.getByRole("button", { name: "How the council weighed (d)" });
    await expect(mark).toHaveAttribute("aria-expanded", "false");
    await mark.click();
    await expect(mark).toHaveAttribute("aria-expanded", "true");
    const weighed = item.locator("#weighed-shop-920-d");
    await expect(weighed.getByText("Added by the skeptic seat: the doubt is at the first order; after it people know how the sizes run")).toBeVisible();
    await expect(weighed.getByText("None of the 5 seats that weighed it ranked it first.")).toBeVisible();
    await expect(weighed.getByRole("listitem")).toHaveCount(5);
    const skeptic = weighed.getByRole("listitem").filter({ hasText: "The skeptic" });
    await expect(skeptic.locator(".score")).toHaveText("6/10");
    await expect(skeptic.getByText("still the cheapest evidence, but harder to show at checkout")).toBeVisible();
    // One at a time: another option's mark closes this one.
    await item.getByRole("button", { name: "How the council weighed (b)" }).click();
    await expect(weighed).toBeHidden();
    const first = item.locator("#weighed-shop-920-b");
    await expect(first.getByText("3 of the 5 seats that weighed it ranked it first.")).toBeVisible();
    await expect(first.getByText("first choice", { exact: true })).toHaveCount(3);

    // From there, the whole council: what came of it, the ranking, the lead planner's line and each seat's reasoning.
    await first.getByRole("button", { name: "The whole council, and what each seat reasoned" }).click();
    const whole = page.getByRole("dialog", { name: "How the council weighed it" });
    await expect(whole.getByText("The council didn't agree, so it's yours to decide.")).toBeVisible();
    await expect(whole.getByRole("definition").filter({ hasText: "(b) most orders are over 50 dollars" })).toBeVisible();
    await expect(whole.getByText("I'd revisit the threshold after 200 orders.")).toBeVisible();
    await expect(whole.locator(".council-ranking .confidence > b")).toHaveText(["72", "60", "52", "35"]);
    const seat = whole.locator(".council-seats > li").filter({ hasText: "The skeptic" });
    await expect(seat.getByText("Read the others, and changed its scores:")).toBeVisible();
    await expect(seat.getByText("Before: (a) 3, (b) 6, (c) 5, (d) 8, medium confidence.")).toBeVisible();
    await whole.getByRole("button", { name: "Close" }).click();
    await expect(whole).toBeHidden();

    // An option the council added is answered by its letter, like any other.
    await item.getByRole("radio", { name: /^\(d\) Free returns on a customer's first order only/ }).check();
    await item.getByRole("button", { name: "Send the answer on #920" }).click();
    await expect(page.getByRole("status")).toContainText("Answer sent on #920.");
    const answered = (await graph.collection("tasks").findOne({ _id: "shop:920" as never })) as unknown as Task;
    expect(answered.notes.at(-1)).toMatchObject({
      by: "operator",
      kind: "answer",
      text: "(d) Free returns on a customer's first order only.",
      topic: "product",
    });

    // Decided for you: one the council settled says so, with each option's score and the same breakdown.
    await page.goto("/t/shop/decided");
    const decided = page.locator("#d920");
    await expect(decided.getByText("The council settled on")).toBeVisible();
    await expect(decided.getByText("Weighed by 3 seats: experience, user, skeptic.")).toBeVisible();
    // Why the operator wasn't asked: the agreement would have, and every seat agreed.
    await expect(
      decided
        .getByRole("definition")
        .filter({ hasText: "the council settled it: every seat that sat (3 of 3) ranked (a) first, and none was unsure of it" })
    ).toBeVisible();
    await expect(decided.locator(".weighed .confidence > b")).toHaveText(["88", "37"]);
    await decided.getByRole("button", { name: "How the council weighed it" }).click();
    const settled = page.getByRole("dialog", { name: "How the council weighed it" });
    await expect(settled.getByText("The council settled it, and flagged it for you to review.")).toBeVisible();
    await expect(settled.locator(".council-seats > li")).toHaveCount(3);
    await settled.getByRole("button", { name: "Close" }).click();
    // It's reviewed like any other flagged call.
    await expect(decided.getByRole("button", { name: "Overturn d920" })).toBeVisible();

    // The task's own page keeps its council. One that stood down (the operator answered while it sat) decided nothing
    // and asked nothing: the page says so, with no lead planner's line, and the question carries no scores.
    await page.goto("/t/shop/tasks/920");
    await expect(page.locator(".council-settled").getByText("The council didn't agree, so it's yours to decide.")).toBeVisible();
    const { outcome: _closed, ...sitting } = splitCouncil();
    const changed = new Date().toISOString();
    await graph.collection("tasks").updateOne({ _id: "shop:920" as never }, {
      $set: { council: standDown(sitting, "the operator answered it while the council sat", "planner"), updatedAt: changed },
      $unset: { "ask.council": "" },
      $inc: { version: 1 },
    } as never);
    await page.reload();
    await expect(page.locator(".council-settled").getByText("Nothing came of the council: the operator answered it while the council sat.")).toBeVisible();
    await page.getByRole("button", { name: "How the council weighed it" }).click();
    const stoodDown = page.getByRole("dialog", { name: "How the council weighed it" });
    await expect(stoodDown.locator(".council-seats > li")).toHaveCount(5);
    await expect(stoodDown.getByText("The lead planner, from the ranking")).toHaveCount(0);
    await stoodDown.getByRole("button", { name: "Close" }).click();
    await page.goto("/t/shop/inbox");
    await expect(page.locator("#task-920 .confidence")).toHaveCount(0);
  } finally {
    await graph.collection("tasks").deleteOne({ _id: "shop:920" as never });
    await graph.collection("decisions").deleteOne({ _id: "shop:d920" as never });
  }
});

test("an item whose title only names the work says what the team proposes, over an agree or a disagree", async () => {
  const { page } = admin;
  const { graph } = await databases();
  // As one raised before headlines were asked for: the task's own title, a reason, a recommendation, and no options.
  await graph.collection("tasks").insertOne({
    _id: "shop:921" as never,
    ...newTask({
      team: "shop",
      by: "planner",
      title: "Real card processor behind the test one",
      kind: "feature",
      status: "question",
      body: "The shop takes test cards only.",
      ask: {
        reason:
          "The processor's contract is in the shop's name (it took a week to sign). Only you can agree to its fees; until then orders stay on test cards.",
        recommendation: "Approve, on conditions: test cards stay the default; no charge is made until you set the live key yourself",
        by: "approver",
        at: new Date().toISOString(),
      },
    }),
    id: "921",
    version: 1,
  });
  try {
    await page.goto("/t/shop/inbox");
    const item = page.locator("#task-921");
    await expect(item.locator("> *").first()).toHaveText("Real card processor behind the test one");
    // The proposal is the ask: whole, under the title, its verdict first, and said nowhere else; the answer is a word.
    await expect(item.locator(".proposes")).toHaveText(
      "The team proposes: Approve, on conditions: test cards stay the default; no charge is made until you set the live key yourself"
    );
    await expect(item.getByText("test cards stay the default")).toHaveCount(1);
    await expect(item.getByRole("radio", { name: "Agree", exact: true })).toBeVisible();
    await expect(item.getByRole("radio", { name: "Disagree, or something else" })).toBeVisible();
    // Why it's the operator's: the part of the reason that says so, without its asides; the whole of it a "more" away.
    const why = item.locator(".why-you");
    await expect(why).toContainText("Why you: Only you can agree to its fees.");
    await expect(why).not.toContainText("it took a week to sign");
    await why.getByRole("button", { name: "more" }).click();
    await expect(why).toContainText("(it took a week to sign)");
    await expect(why.locator(".read")).toHaveText("Only you can agree to its fees; until then orders stay on test cards.");
    // Who asked is in More detail, with the task's brief.
    await item.getByText("More detail").click();
    await expect(item.locator(".task-line")).toHaveText("Asked by the approver");
    await expect(item.getByText("The shop takes test cards only.")).toBeVisible();
  } finally {
    await graph.collection("tasks").deleteOne({ _id: "shop:921" as never });
  }
});

test("a decision the council settled is in the task graph: dated, before the task it was decided on and the work that followed", async () => {
  const { page } = admin;
  const { graph } = await databases();
  // As a6g council close records one (councils.ts), on a task; and a task the planner added because of it
  // (a6g task add … --decision d930).
  const task = (id: string, fields: Partial<Task> & Pick<Task, "title" | "kind" | "status">) =>
    graph.collection("tasks").insertOne({ _id: `shop:${id}` as never, ...newTask({ team: "shop", by: "planner", ...fields }), id, version: 1 });
  await task("930", { title: "Order confirmation page", kind: "feature", status: "approved" });
  await task("931", { title: "Show the carrier's estimate as an estimate", kind: "feature", status: "proposed", decision: "d930" });
  const record = { ...councilDecision("d930"), tasks: ["930"] };
  await graph.collection("decisions").insertOne({ _id: "shop:d930" as never, ...record, version: 1 });
  try {
    // Decided for you: where it was decided, what it led to, the day, and the way to its place in the graph.
    await page.goto("/t/shop/decided");
    const decided = page.locator("#d930");
    await expect(decided.getByText(/^Settled by the council on \d{1,2} \w{3} \d{4} \(/)).toBeVisible();
    const fact = (term: string) => decided.locator(`dl.facts dt:text-is("${term}") + dd`);
    await expect(fact("Decided on").getByRole("link", { name: "#930 Order confirmation page" })).toHaveAttribute("href", "/t/shop/tasks/930");
    await expect(fact("Led to").getByRole("link", { name: "#931 Show the carrier's estimate as an estimate" })).toBeVisible();
    const place = fact("In the graph").getByRole("link");
    await expect(place).toHaveAttribute("href", "/t/shop/graph?at=d930");
    await place.click();
    // Once it's drawn, the address says the level it opened on (components/level-graph.tsx): the work in no journey.
    await expect(page).toHaveURL(/\/t\/shop\/graph\?at=none$/);
    // On the level of the task it was decided on: a card of its own kind, saying who settled it and what.
    const cards = page.locator(".level-graph .react-flow__node");
    const card = cards.filter({ hasText: "What does the order confirmation say first?" });
    await expect(card.getByText("Team decision", { exact: true })).toBeVisible();
    await expect(card.getByText(/^→ When it will arrive[\s\S]*council of 3 · design[\s\S]*about #930 · led to #931$/)).toBeVisible();
    await expect(card.getByText("To review")).toBeVisible();
    await expect(cards.filter({ hasText: "Order confirmation page" })).toBeVisible();
    await expect(cards.filter({ hasText: "Show the carrier's estimate as an estimate" })).toBeVisible();
    // The key above the drawing says what it is.
    await expect(page.locator(".graph-key").getByText("Team decision", { exact: true })).toBeVisible();

    // The work that followed says which decision it follows from; the task it was decided on, what was decided there.
    await page.goto("/t/shop/tasks/931");
    const stands = page.getByRole("region", { name: "Where it stands" });
    await expect(
      stands.locator('dt:text-is("Follows from") + dd').getByRole("link", { name: /^d930 What does the order confirmation say first\?/ })
    ).toHaveAttribute("href", "/t/shop/decided?all=yes#d930");
    await page.goto("/t/shop/tasks/930");
    await expect(stands.locator('dt:text-is("Decided here") + dd')).toContainText(
      "d930 What does the order confirmation say first? → When it will arrive"
    );

    // The overview's drawing has it too, with its lines to both tasks.
    await page.goto("/t/shop");
    const box = page.locator(".graph .node.decision").filter({ hasText: "d930" });
    await expect(box).toContainText("What does the order confirmation say first? → When it will arrive (team decision by council of 3)");
    // Overturned, it's struck through there, and marked on its card.
    await graph.collection("decisions").updateOne({ _id: "shop:d930" as never }, {
      $set: { review: { verdict: "overturned", note: "Lead with the order number.", by: "operator", at: new Date().toISOString(), control: "k0" } },
    } as never);
    await page.reload();
    await expect(page.locator(".graph .node.decision.overturned").filter({ hasText: "d930" })).toHaveCount(1);
    await page.goto("/t/shop/graph?at=d930");
    await expect(card.getByText(/council of 3 · design · you overturned it/)).toBeVisible();
  } finally {
    await graph.collection("tasks").deleteMany({ _id: { $in: ["shop:930", "shop:931"] } as never });
    await graph.collection("decisions").deleteOne({ _id: "shop:d930" as never });
  }
});

test("a council that settled on an option as its seats would change it says so: the change, the last question, and each seat's answer", async () => {
  const { page } = admin;
  const { graph } = await databases();
  // As a6g council close records one where the seat that differed named its change and every seat took it (councils.ts).
  await graph.collection("decisions").insertOne({ _id: "shop:d940" as never, ...councilDecision("d940", amendedCouncil()), version: 1 });
  try {
    await page.goto("/t/shop/decided");
    const decided = page.locator("#d940");
    // What it settled on is the option with its change, word for word.
    await expect(
      decided.getByText(
        "Next opening only: after closing, orders are for next morning; no day to pick, with: next-morning orders closing at a set evening time"
      )
    ).toBeVisible();
    await decided.getByRole("button", { name: "How the council weighed it" }).click();
    const whole = page.getByRole("dialog", { name: "How the council weighed it" });
    await expect(
      whole.getByText(/took \(d\) as its first choice with “next-morning orders closing at a set evening time” \(asked for by the business seat\)/)
    ).toBeVisible();
    const last = whole.locator(".last-question");
    await expect(last.getByRole("heading", { name: "The last question" })).toBeVisible();
    await expect(last.getByText("with, from the business:")).toBeVisible();
    await expect(last.getByText("all would")).toBeVisible();
    await expect(last.getByText("operator, business, skeptic would.")).toBeVisible();
    // Each seat's own part in it: the change it named, and its answer.
    const business = whole.locator(".council-seats > li").filter({ hasText: "The business" });
    await expect(business.getByText("Would rank (d) first with:")).toBeVisible();
    await expect(business.getByText("Asked last, would take it so changed (medium confidence):")).toBeVisible();
    await whole.getByRole("button", { name: "Close" }).click();
  } finally {
    await graph.collection("decisions").deleteOne({ _id: "shop:d940" as never });
  }
});

test("a council's seats say what they reason from; one that says it's the operator's sends an agreed council to them, with what nobody could check", async () => {
  const { page } = admin;
  const { graph } = await databases();
  const WHY = "It changes what the shop promises a customer, which you wrote.";
  // As a6g council close raises one its seats agreed on and a seat sent up, and records one it settled (councils.ts).
  const sent = councilQuestion(agreedCouncil({ theirs: WHY }), "Order confirmation", "What the confirmation page leads with.");
  await graph.collection("tasks").insertOne({ _id: "shop:945" as never, ...newTask({ team: "shop", by: "planner", ...sent }), id: "945", version: 1 });
  await graph.collection("decisions").insertOne({ _id: "shop:d945" as never, ...councilDecision("d945"), version: 1 });
  try {
    // Waiting on you: agreed, and yours all the same. Why is behind More detail, and in the council's own view.
    await page.goto("/t/shop/inbox");
    const item = page.locator("#task-945");
    await expect(item.getByRole("heading", { name: "What does the order confirmation say first?" })).toBeVisible();
    await item.getByText("More detail").click();
    await expect(
      item.getByText(
        /the council agreed \(every seat that sat \(3 of 3\) ranked \(a\) first, and none was unsure of it; the user seat asked that the operator decide/
      )
    ).toBeVisible();
    await item.getByRole("button", { name: "How the council weighed (a)" }).click();
    await item.getByRole("button", { name: "The whole council, and what each seat reasoned" }).click();
    const whole = page.getByRole("dialog", { name: "How the council weighed it" });
    await expect(whole.getByText("The council agreed, and it's yours to decide all the same.")).toBeVisible();
    await expect(whole.locator(".sent-up").getByText("The people who use it said it's yours to decide:")).toBeVisible();
    await expect(whole.locator(".sent-up").getByText(WHY)).toBeVisible();
    // Each seat's ground, before its reasoning; and what it couldn't check.
    const user = whole.locator(".council-seats > li").filter({ hasText: "The people who use it" });
    await expect(user.getByText("Reasons from:")).toBeVisible();
    await expect(user.getByText(/After paying, people come back to the page to see when the order arrives/)).toBeVisible();
    await expect(user.getByText("Says it's yours to decide:")).toBeVisible();
    await expect(whole.getByRole("heading", { name: "What the seats couldn't check" })).toBeVisible();
    await expect(whole.locator(".unchecked").getByText("whether the carrier's estimate is good enough to show as a date")).toBeVisible();
    await whole.getByRole("button", { name: "Close" }).click();
    // Decided for you: what a settled council couldn't check is said with the decision.
    await page.goto("/t/shop/decided");
    await expect(page.locator('#d945 dl.facts dt:text-is("Couldn\'t check") + dd')).toContainText(
      "whether the carrier's estimate is good enough to show as a date (the skeptic)"
    );
  } finally {
    await graph.collection("tasks").deleteOne({ _id: "shop:945" as never });
    await graph.collection("decisions").deleteOne({ _id: "shop:d945" as never });
  }
});

test("the admin sets how often a message may reach them; answers that take the recommendation say so, and the hints come from those", async () => {
  const { page } = admin;
  const { graph } = await databases();
  await page.goto("/t/shop/agreement");
  const inForce = page.getByRole("region", { name: "In force" });
  await expect(inForce.getByText("as the team's own settings say")).toBeVisible();
  // Nothing points anywhere yet: one overturned call isn't a pattern.
  const hints = page.getByRole("region", { name: /^What your reviews and answers suggest/ });
  await expect(hints).toHaveCount(0);

  // A digest, at most once every two hours, in place of the team's own setting.
  const form = page.getByRole("region", { name: "Change the rest" });
  await expect(form.getByRole("radio", { name: /^As the team's own settings say/ })).toBeChecked();
  await form.getByRole("radio", { name: /^A digest/ }).check();
  const every = form.getByLabel("A digest's window, in hours");
  await expect(every).toHaveAttribute("min", "0.25");
  await expect(every).toHaveAttribute("max", "168");
  await every.fill("2");
  await form.getByRole("button", { name: "Change the agreement" }).click();
  await expect(page.getByRole("status")).toContainText("The agreement changed: messages: a digest, at most one every 2 h.");
  const made = (await shopControls("agreement")).at(-1);
  // The rest of the agreement is as it was.
  expect(made).toMatchObject({
    kind: "agreement",
    by: expect.stringMatching(/^web:s\d+$/),
    agreement: {
      level: "hands-on",
      topics: { scope: "ask", design: "decide" },
      notes: "Away until Monday: batch what can wait.",
      contact: { mode: "digest", everyMin: 120 },
    },
  });
  await expect(inForce.getByText("a digest, at most one every 2 h")).toBeVisible();
  await expect(form.getByRole("radio", { name: /^A digest/ })).toBeChecked();
  await expect(every).toHaveValue("2");

  // Three questions about cost, as the planner raises them under that agreement (the hints count only what happened
  // since it was set). The operator took the team's recommendation on two already; an approver's escalation waits
  // beside them.
  const at = new Date().toISOString();
  const question = (id: string, title: string, fields: Partial<Task>) => ({
    _id: `shop:${id}` as never,
    ...newTask({ team: "shop", title, kind: "research", status: "question", by: "planner", ...fields }),
    id,
    version: 1,
  });
  const cost = (plan: string) => ({
    reason: `what the ${plan} costs each month is the operator's`,
    recommendation: "(a) the smaller plan, until the shop outgrows it",
    by: "planner",
    at,
    topic: "cost" as const,
    stakes: "high" as const,
    confidence: "low" as const,
    rule: "hands-on: high stakes with low confidence is asked",
    agreement: made?.id ?? null,
  });
  const took = { at, by: "operator", text: "Go with your recommendation: (a) the smaller plan, until the shop outgrows it", kind: "answer" as const };
  await graph.collection("tasks").insertMany([
    question("901", "Q: which search plan?", { ask: cost("search plan"), notes: [{ ...took, took: "recommendation", topic: "cost" }] }),
    question("902", "Q: which email plan?", { ask: cost("email plan"), notes: [{ ...took, took: "recommendation", topic: "cost" }] }),
    question("903", "Q: which image plan?", {
      ask: cost("image plan"),
      body: "Images are resized by a service. Options: (a) the smaller plan, 20 dollars a month; (b) the larger one, 80 dollars a month.",
    }),
    question("904", "A loyalty scheme", {
      kind: "feature",
      ask: {
        reason: "larger than the approver may approve",
        recommendation: "build it after checkout is done",
        by: "approver",
        at,
        rule: "the approval rules: size L is over this team's M (team.json approval)",
      },
    }),
  ]);
  try {
    await page.goto("/t/shop/inbox");
    // An escalation says the approval rule that sent it up: the team's own setting, so nothing here changes it.
    const escalated = page.locator("#task-904");
    await escalated.getByText("More detail").click();
    await expect(escalated.getByText("Asked because: the approval rules: size L is over this team's M (team.json approval).")).toBeVisible();
    await expect(escalated.getByRole("link", { name: "Change what the team asks you" })).toHaveCount(0);
    // The third: the option the recommendation names, with nothing added, is the recommendation as it stood, and is
    // recorded in the recommendation's own words.
    const item = page.locator("#task-903");
    await item.getByText("More detail").click();
    await expect(item.getByRole("link", { name: "Change what the team asks you" })).toBeVisible();
    await item.getByRole("radio", { name: /^\(a\) the smaller plan, 20 dollars a month/ }).check();
    await item.getByRole("button", { name: "Send the answer on #903" }).click();
    await expect(page.getByRole("status")).toContainText("Answer sent on #903.");
    const answered = (await graph.collection("tasks").findOne({ _id: "shop:903" as never })) as unknown as Task;
    expect(answered.notes.at(-1)).toMatchObject({
      by: "operator",
      kind: "answer",
      text: "Go with your recommendation: (a) the smaller plan, until the shop outgrows it",
      took: "recommendation",
      topic: "cost",
    });

    // Three of three: the agreement's page says what that suggests, and changes nothing itself.
    await page.goto("/t/shop/agreement");
    await expect(hints.getByText("since it was last changed, and at most the last 30 days")).toBeVisible();
    await expect(hints.getByText("You took the team's recommendation, as it stood, on all 3 cost questions it asked.")).toBeVisible();
    await expect(hints.getByText("Never ask about Cost")).toBeVisible();
    await expect(hints.getByText("a6g agreement shop --never cost")).toBeVisible();
    await expect(hints.getByRole("link", { name: "below" })).toHaveAttribute("href", "#change");
    await expect(form.getByLabel(/^Cost/)).toHaveValue("follow");
    expect(await shopControls("agreement")).toHaveLength(3);
  } finally {
    await graph.collection("tasks").deleteMany({ _id: { $in: ["shop:901", "shop:902", "shop:903", "shop:904"] as never[] } });
  }
  await page.goto("/t/shop/agreement");
  await expect(hints).toHaveCount(0);
});

test("the admin confirms the principle a question carries with their answer, reads it on the agreement's page, and withdraws it", async () => {
  const { page } = admin;
  const { graph, accounts } = await databases();
  const tasks = graph.collection("tasks");
  const at = new Date().toISOString();
  const PRINCIPLE = "What the first customers haven't shown is counted before it's built";
  await tasks.insertOne({
    _id: "shop:931" as never,
    ...newTask({
      team: "shop",
      title: "Q: a gift receipt?",
      kind: "research",
      status: "question",
      by: "planner",
      body: "Some customers buy for someone else.",
      ask: {
        reason: "nobody knows how many buy for someone else",
        recommendation: "(b) it costs a line on the order page, and shows whether it's wanted",
        headline: "Offer a gift receipt at checkout?",
        options: ["Yes, build it now", "Count how many ask first"],
        by: "planner",
        at,
        topic: "product",
        stakes: "high",
        confidence: "low",
        rule: "hands-on: high stakes with low confidence is asked",
        agreement: null,
        principle: PRINCIPLE,
      },
    }),
    id: "931",
    version: 1,
  });
  try {
    await page.goto("/t/shop/inbox");
    const item = page.locator("#task-931");
    // The tick goes with the team's recommendation as it stands: not before an answer is chosen, nor with another.
    const tick = item.getByRole("checkbox", { name: /^Decide ones like this yourselves from now on/ });
    await expect(tick).toHaveCount(0);
    await item.getByRole("radio", { name: /^\(a\) Yes, build it now/ }).check();
    await expect(tick).toHaveCount(0);
    await item.getByRole("radio", { name: /^\(b\) Count how many ask first/ }).check();
    await expect(tick).toBeVisible();
    await expect(tick).not.toBeChecked();
    await expect(item.getByText(PRINCIPLE)).toBeVisible();
    await tick.check();
    await item.getByRole("button", { name: "Send the answer on #931" }).click();
    await expect(page.getByRole("status")).toContainText("The team decides the next question like it by p931, and flags it for you.");
    const answered = (await tasks.findOne({ _id: "shop:931" as never })) as unknown as Task;
    expect(answered.notes.at(-1)).toMatchObject({ by: "operator", kind: "answer", took: "recommendation", topic: "product", principle: PRINCIPLE });
    expect(answered.history.at(-1)?.what).toMatch(/; confirmed the principle p931$/);

    // On the agreement's page, with the answer it came from. Withdrawn there, the team no longer decides by it.
    await page.goto("/t/shop/agreement");
    const principles = page.getByRole("region", { name: /^Principles you confirmed/ });
    await expect(principles.getByText(PRINCIPLE)).toBeVisible();
    await expect(principles.getByRole("link", { name: "#931" })).toHaveAttribute("href", "/t/shop/tasks/931");
    await principles.getByRole("button", { name: "Withdraw p931" }).click();
    await expect(page.getByRole("status")).toContainText("Withdrawn. The team no longer decides by p931");
    await expect(principles.getByText("None in force.")).toBeVisible();
    await principles.getByText("Ended (1)").click();
    await expect(principles.getByText(/the operator withdrew it on \d{4}-\d\d-\d\d\./)).toBeVisible();
    const kept = (await tasks.findOne({ _id: "shop:931" as never })) as unknown as Task;
    expect(kept.notes.at(-1)?.withdrawn).toMatch(/^\d{4}-\d\d-\d\dT/);
    expect(kept.history.at(-1)).toMatchObject({ by: "operator", what: "withdrew principle p931" });
    await expect
      .poll(() => accounts.collection("audit").findOne({ action: "principle.withdrawn", outcome: "ok" }))
      .toMatchObject({ team: "shop", target: "p931", detail: PRINCIPLE });
  } finally {
    await tasks.deleteOne({ _id: "shop:931" as never });
  }
  await page.goto("/t/shop/agreement");
  await expect(page.getByRole("region", { name: /^Principles you confirmed/ })).toHaveCount(0);
});

test("an answer or a decision on a task the team changed after the page was loaded comes back with the task as it stands", async () => {
  const { page } = admin;
  const { graph } = await databases();
  const tasks = graph.collection("tasks");
  const at = new Date().toISOString();
  const doc = (id: string, fields: Parameters<typeof newTask>[0]) => ({ _id: `shop:${id}` as never, ...newTask(fields), id, version: 1 });
  const stored = async (id: string): Promise<Task> => (await tasks.findOne({ _id: `shop:${id}` as never })) as unknown as Task;
  await tasks.insertMany([
    doc("911", {
      team: "shop",
      title: "Q: which courier?",
      kind: "research",
      status: "question",
      by: "planner",
      body: "Parcels need a courier. Options: (a) the national post, slower and cheaper; (b) a courier, the next day.",
      ask: { reason: "what delivery costs is the operator's", recommendation: "(a) the national post, slower and cheaper", by: "planner", at },
    }),
    doc("912", { team: "shop", title: "Gift wrapping", kind: "feature", status: "proposed", by: "planner", body: "Wrap an order for a small fee." }),
  ]);
  try {
    await page.goto("/t/shop/inbox");
    const item = page.locator("#task-911");
    const post = item.getByRole("radio", { name: /^\(a\) the national post, slower and cheaper/ });
    await expect(post).toBeVisible();
    // The planner learns something and puts the question the other way round, while the page is open.
    const changed = new Date().toISOString();
    await tasks.updateOne({ _id: "shop:911" as never }, {
      $set: { "ask.recommendation": "(b) the national post, now that it delivers the next day", "ask.at": changed, updatedAt: changed },
      $push: {
        notes: {
          at: changed,
          by: "planner",
          text: "The post now delivers the next day. Options: (a) a courier, at twice the price; (b) the national post. Recommendation: (b) the national post.",
        },
      },
      $inc: { version: 1 },
    } as never);
    // (a) on this page is the post; on the task it's the courier now. The answer isn't recorded against either.
    await post.check();
    await item.getByRole("button", { name: "Send the answer on #911" }).click();
    // Refused: it comes back, said in a toast and kept beside the question.
    const changedWords = "The team changed #911 after this page was loaded. It's shown as it stands now: read it again, then answer.";
    await expect(page.locator(".toast.error")).toContainText(changedWords);
    await expect(item.locator(".notice.error")).toHaveText(changedWords);
    expect((await stored("911")).notes.filter((n) => n.by === "operator")).toHaveLength(0);
    const courier = item.getByRole("radio", { name: /^\(a\) a courier, at twice the price/ });
    await expect(courier).toBeVisible();
    await expect(courier).not.toBeChecked();
    await courier.check();
    await item.getByRole("button", { name: "Send the answer on #911" }).click();
    await expect(page.getByRole("status")).toContainText("Answer sent on #911.");
    expect((await stored("911")).notes.at(-1)).toMatchObject({ by: "operator", kind: "answer", text: "(a) a courier, at twice the price." });

    // A proposal the planner edits while the Decisions page is open: the decision is on what was read.
    await page.goto("/t/shop/proposals");
    await page.locator("#task-912").getByText("Reject…", { exact: true }).click();
    await expect(page.getByRole("button", { name: "Reject #912" })).toBeVisible();
    await tasks.updateOne({ _id: "shop:912" as never }, { $set: { body: "Wrap every order, at no charge.", updatedAt: changed }, $inc: { version: 1 } });
    await page.locator("#reject-912").fill("Not this quarter");
    await page.getByRole("button", { name: "Reject #912" }).click();
    // Refused in place, in a toast; the task is shown as it stands.
    await expect(page.locator(".toast.error")).toContainText(
      "#912 changed after this page was loaded. It's shown as it stands now: read it again, then decide."
    );
    expect(await stored("912")).toMatchObject({ status: "proposed" });
    // The page shown again keeps the reason's field open where it can; it's opened again where it isn't, which may be a
    // moment after the toast.
    await expect(async () => {
      if (!(await page.locator("#reject-912").isVisible())) await page.locator("#task-912").getByText("Reject…", { exact: true }).click();
      await page.locator("#reject-912").fill("Not this quarter", { timeout: 1_000 });
      await page.getByRole("button", { name: "Reject #912" }).click({ timeout: 1_000 });
    }).toPass({ timeout: 10_000 });
    await expect(page.getByRole("status")).toContainText("#912 rejected.");
    expect(await stored("912")).toMatchObject({ status: "rejected" });
  } finally {
    await tasks.deleteMany({ _id: { $in: ["shop:911", "shop:912"] as never[] } });
  }
});

test("the admin switches between teams, staying on the same page", async () => {
  const { page } = admin;
  await page.goto("/");
  await expect(page.getByRole("listitem").filter({ hasText: "Shop" }).getByRole("link", { name: "Board" })).toBeVisible();
  await page.goto("/t/shop/board");
  // It closes like a menu: on Escape, and on a click elsewhere.
  await page.getByText("Switch team").click();
  await expect(page.getByRole("link", { name: /^Blog/ })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("link", { name: /^Blog/ })).toBeHidden();
  await page.getByText("Switch team").click();
  await page.getByRole("heading", { name: "Shop", level: 1 }).click();
  await expect(page.getByRole("link", { name: /^Blog/ })).toBeHidden();
  await page.getByText("Switch team").click();
  await page.getByRole("link", { name: /^Blog/ }).click();
  await expect(page).toHaveURL(/\/t\/blog\/board$/);
  await expect(page.getByRole("heading", { name: "Blog", level: 1 })).toBeVisible();
  await expect(lane(page, "Approved").getByRole("link", { name: "Write the launch post" })).toBeVisible();
  // From one task's page, to the other team's list: ids are a team's own.
  await page.goto("/t/blog/tasks/1");
  await page.getByText("Switch team").click();
  await page.getByRole("link", { name: /^Shop/ }).click();
  await expect(page).toHaveURL(/\/t\/shop\/board$/);
});

// Running the factory from the app (docs/plans/run-from-the-site.md): the Teams page that folds, a team's
// subscriptions, and asking a Mac to start a project.

test("the Teams page folds: its key goes to the team, and what's left open is kept, one at a time or all", async () => {
  const { page } = admin;
  await page.goto("/");
  await page.evaluate(() => {
    localStorage.removeItem("a6g.teams.open");
    localStorage.removeItem("a6g.teams.one");
  });
  await page.reload();
  const shop = page.locator("details#shop");
  const blog = page.locator("details#blog");
  await expect(page.getByRole("heading", { name: /^All teams/ })).toBeVisible();
  // A shut row still says how the team is; an open one shows where its work stands and the ways in.
  await page.getByRole("button", { name: "Collapse all" }).click();
  await expect(shop).toHaveJSProperty("open", false);
  await expect(shop.locator(":scope > summary")).toContainText("at work");
  await expect(shop.getByRole("link", { name: "Board" })).toBeHidden();
  await shop.locator(":scope > summary").click();
  await expect(shop.getByRole("link", { name: "Board" })).toBeVisible();
  await expect(shop.getByRole("link", { name: "Add a task" })).toHaveAttribute("href", "/t/shop/add");
  await expect(shop.locator(".counts li")).toHaveCount(7);
  // Folding has its own words; the row's key says where it goes.
  await expect(page.getByRole("link", { name: "Shop: overview" })).toHaveAttribute("href", "/t/shop");

  // Kept in this browser.
  await page.reload();
  await expect(page.locator("details#shop")).toHaveJSProperty("open", true);
  await expect(page.locator("details#blog")).toHaveJSProperty("open", false);

  // One at a time: opening one shuts the other; all can't be opened while it holds.
  const one = page.getByRole("button", { name: "One at a time" });
  await one.click();
  await expect(one).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("button", { name: "Expand all" })).toBeDisabled();
  await blog.locator(":scope > summary").click();
  await expect(blog).toHaveJSProperty("open", true);
  await expect(shop).toHaveJSProperty("open", false);
  // A link that names a team opens that one.
  await page.goto("/#shop");
  await expect(page.locator("details#shop")).toHaveJSProperty("open", true);
  await expect(page.locator("details#blog")).toHaveJSProperty("open", false);
  await one.click();
  await page.getByRole("button", { name: "Expand all" }).click();
  await expect(page.locator("details.team[open]")).toHaveCount(2);
  await page.evaluate(() => {
    localStorage.removeItem("a6g.teams.open");
    localStorage.removeItem("a6g.teams.one");
  });
});

test("a team no Mac runs is marked and its answers wait; the admin takes it off the site with a code and puts it back; Teams names the Macs' teams it doesn't show", async () => {
  test.setTimeout(150_000);
  const { page } = admin;
  const { graph, accounts } = await databases();
  const teams = graph.collection<{ _id: string; status?: { at: string } }>("teams");
  const was = { blog: (await teams.findOne({ _id: "blog" }))?.status?.at, shop: (await teams.findOne({ _id: "shop" }))?.status?.at };
  // The admin's Mac also leads a team whose tasks are in files.
  const machines = accounts.collection<{ _id: string; teams?: unknown[] }>("machines");
  const atticTeams = (await machines.findOne({ name: "attic" }))?.teams ?? [];
  const notes = {
    name: "notes",
    title: "Notes",
    part: "lead",
    store: "files",
    factory: "0.8.1",
    state: "paused",
    planner: null,
    members: {},
    home: "~/code/notes-a6g",
  };
  await machines.updateOne({ name: "attic" }, { $set: { teams: [...atticTeams, notes] } });
  // Blog's Mac last reported two hours ago; Shop's just now.
  await teams.updateOne({ _id: "blog" }, { $set: { "status.at": new Date(Date.now() - 2 * 3_600_000).toISOString() } });
  await teams.updateOne({ _id: "shop" }, { $set: { "status.at": new Date().toISOString() } });
  try {
    await page.goto("/");
    await expect(page.locator("details#blog > summary")).toContainText("no Mac runs it");
    await expect(page.locator("details#shop > summary")).not.toContainText("no Mac runs it");
    // A team a linked Mac runs with its tasks in files is named under the rows, and why it isn't one.
    const foot = page.locator(".teams-foot");
    await expect(foot).toContainText("Notes on attic keeps its tasks in files there");
    await foot.getByText("How to bring Notes here").click();
    await expect(foot.locator(".command code")).toHaveCount(6);
    await expect(foot).toContainText("In the team's checkout (~/code/notes-a6g)");
    await page.goto("/t/blog/inbox");
    await expect(page.locator(".team-head")).toContainText("no Mac runs it");
    await expect(page.getByText(/^No Mac runs this team now \(last heard from .*\): an answer waits until one does\.$/)).toBeVisible();

    // Shop's Mac runs it: its Settings say to unregister it there, and have no form.
    await page.goto("/t/shop/settings");
    const panel = page.getByRole("region", { name: "On the site" });
    await expect(panel).toContainText("A Mac runs it: it last reported just now.");
    await expect(panel.getByText("a6g unregister shop")).toBeVisible();
    await expect(panel.getByRole("button", { name: "Take it off the site" })).toHaveCount(0);

    // Blog comes off with a note, at once.
    await page.goto("/t/blog/settings");
    await expect(panel).toContainText("No Mac runs it now: it was last heard from 2 h ago.");
    await panel.locator("summary", { hasText: "Take it off the site" }).click();
    await panel.getByLabel("Why (optional, for the record)").fill("A trial that's over");
    await panel.getByRole("button", { name: "Take it off the site" }).click();
    await expect(page.getByRole("status")).toContainText("Taken off the site.");
    await expect(page.locator(".notice.off-site")).toContainText("Taken off the site");
    await expect(panel).toContainText("by an admin, here (“A trial that's over”)");
    // Off every list: Teams (named at the foot instead), Waiting on you, the switcher.
    await page.goto("/");
    await expect(page.locator("details#blog")).toHaveCount(0);
    await expect(page.locator(".teams-foot")).toContainText("Taken off the site: Blog. Each one's Settings put it back.");
    await page.goto("/inbox");
    await expect(page.getByRole("heading", { name: "Waiting on you", level: 1 })).toBeVisible();
    await expect(page.locator("main")).not.toContainText("Blog");
    const recorded = await graph
      .collection("controls")
      .find({ team: "blog", kind: { $in: ["retire", "restore"] } })
      .toArray();
    expect(recorded.map((c) => [c.kind, c.by.startsWith("web:"), c.note])).toEqual([["retire", true, "A trial that's over"]]);
    await expect
      .poll(() => accounts.collection("audit").findOne({ team: "blog", action: "team.retired", outcome: "ok" }))
      .toMatchObject({
        detail: "A trial that's over",
      });

    // And back on, from its Settings: the notice on every page of it links there.
    await page.goto("/t/blog");
    await page.locator(".notice.off-site").getByRole("link", { name: "Put it back" }).click();
    await expect(page).toHaveURL(/\/t\/blog\/settings#site$/);
    await panel.getByRole("button", { name: "Put it back on the site" }).click();
    await expect(page.getByRole("status")).toContainText("Back on the site");
    await expect(page.locator(".notice.off-site")).toHaveCount(0);
    await page.goto("/");
    await expect(page.locator("details#blog")).toHaveCount(1);
    await expect(page.locator(".teams-foot")).not.toContainText("Taken off the site");
  } finally {
    for (const team of ["blog", "shop"] as const) await teams.updateOne({ _id: team }, { $set: { "status.at": was[team] ?? new Date().toISOString() } });
    await machines.updateOne({ name: "attic" }, { $set: { teams: atticTeams } });
  }
});

test("the admin chooses a team's subscriptions with a code, from what its Mac reports; an older team is told where they're chosen", async () => {
  const { page } = admin;
  const { graph, accounts } = await databases();
  // A team whose Mac doesn't report its subscriptions has no form.
  await page.goto("/t/shop/settings");
  const panel = page.getByRole("region", { name: "Subscriptions" });
  await expect(panel).toContainText("chosen on its Mac for now");
  await expect(panel.getByText("Change the order")).toHaveCount(0);

  // Its lead reports them: two on its list (one used up), one not, and the reviewers with an order of their own.
  const soon = new Date(Date.now() + 2 * 86_400_000).toISOString();
  await graph.collection<{ _id: string }>("teams").updateOne(
    { _id: "shop" },
    {
      $set: {
        "status.subscriptions": {
          available: [
            { name: "default", percent: 41, resetsAt: soon, closed: null },
            { name: "work", percent: 100, resetsAt: soon, closed: "work has used its week" },
            { name: "spare", percent: null, resetsAt: null, closed: null },
          ],
          use: { "*": ["work", "default"], reviewer: ["default"] },
          roles: { planner: "default", builder: "default", reviewer: "default" },
          moving: {},
          waiting: {},
        },
      },
    }
  );
  await page.reload();
  await expect(panel.getByRole("heading", { name: "The order for the planner and builders" })).toBeVisible();
  const listed = panel.locator("ol.subs > li");
  await expect(listed).toHaveCount(3);
  await expect(listed.nth(0)).toContainText("work");
  await expect(listed.nth(0)).toContainText("closed");
  await expect(listed.nth(0)).toContainText("100% of its week used · opens again");
  await expect(listed.nth(2)).toContainText("not in its order");
  await expect(panel).toContainText("The reviewers have an order of their own: default.");

  // The form starts from the order in force, and says what changing it leaves alone.
  await panel.getByText("Change the order").click();
  await expect(panel.getByLabel("Whose order")).toContainText("The planner and builders");
  await expect(panel).toContainText("The reviewers keep their own order (default).");
  await panel.getByRole("button", { name: "Move default up" }).click();
  await panel.getByRole("button", { name: "Add spare to the list" }).click();
  // A wrong code changes nothing, and the form stays as it was, the order chosen kept.
  await panel.getByLabel(/Code from your authenticator/).fill("000000");
  await panel.getByRole("button", { name: "Save this order" }).click();
  await expect(page.locator(".toast.error")).toBeVisible();
  expect(await shopControls("subscriptions")).toHaveLength(0);
  await expect(panel.getByRole("button", { name: "Save this order" })).toBeVisible();

  await panel.getByLabel(/Code from your authenticator/).fill(await freshCode(page, state().admin.totpURI));
  await panel.getByRole("button", { name: "Save this order" }).click();
  await expect(page.locator(".toast")).toContainText("The team runs on default, then work, then spare.");
  // The newest by when it was asked: ids sort as text, so k10 comes before k9.
  const newest = () => graph.collection("controls").findOne({ team: "shop", kind: "subscriptions" }, { sort: { at: -1 } });
  expect(await newest()).toMatchObject({
    by: expect.stringMatching(/^web:s\d+$/),
    subscriptions: { role: null, use: ["default", "work", "spare"] },
  });
  await expect
    .poll(() => accounts.collection("audit").findOne({ team: "shop", action: "team.subscriptions", outcome: "ok" }))
    .toMatchObject({
      detail: "The team runs on default, then work, then spare",
    });
  // Until the Mac says it has it, the panel says what was asked.
  await expect(panel).toContainText("default, then work, then spare. The team's Mac applies it within a minute.");

  // One role's own order: cleared, they follow the team's again.
  await panel.getByText("Change the order").click();
  await panel.getByLabel("Whose order").selectOption("reviewer");
  await expect(panel).toContainText("This replaces the reviewers' own order.");
  await panel.getByRole("button", { name: "Take default off the list" }).click();
  await panel.getByLabel(/Code from your authenticator/).fill(await freshCode(page, state().admin.totpURI));
  await panel.getByRole("button", { name: "Save this order" }).click();
  await expect(page.locator(".toast")).toContainText("The reviewers follow the team's list.");
  expect(await newest()).toMatchObject({ subscriptions: { role: "reviewer", use: [] } });

  // Blog is published as an older factory version publishes: its subscriptions are chosen on its Mac.
  await page.goto("/t/blog/settings");
  await expect(page.getByRole("region", { name: "Subscriptions" })).toContainText("a6g subscriptions use blog");
  await graph.collection("controls").deleteMany({ team: "shop", kind: "subscriptions" });
  await graph.collection<{ _id: string }>("teams").updateOne({ _id: "shop" }, { $unset: { "status.subscriptions": "" } });
});

test("the admin asks a Mac of theirs to start a project: each step as the Mac says it, one that stopped with its command, and taking an ask back", async ({
  browser,
}) => {
  const { page } = admin;
  const { graph, accounts } = await databases();
  // A field of the form by its own name, whole: "Title" is also a word in a choice's hint.
  const field = (name: string) => page.getByRole("textbox", { name, exact: true });
  // No Mac of theirs starts projects until it's said at its terminal: the page says how.
  await page.goto("/new");
  await expect(page.getByText("None of your Macs starts projects yet, so there's no form here yet.")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Turn it on at one of your Macs" })).toBeVisible();
  // Their one Mac is there by name, with why it can't be asked and what to run on it, open.
  const only = page.locator(".mac-off");
  await expect(only).toHaveCount(1);
  await expect(only).toContainText("attic");
  await expect(only).toContainText("not turned on");
  await expect(page.getByText("mkdir -p ~/code && a6g connect app --projects ~/code && a6g connect app --test")).toBeVisible();

  // Their Mac reports that it does, with what it offers.
  const attic = await accounts.collection<{ _id: string }>("machines").findOne({ name: "attic" });
  expect(attic).toBeTruthy();
  const offers = { dir: "~/code", repos: ["blog-engine"], subscriptions: [{ name: "default", percent: 41 }] };
  await accounts
    .collection<{ _id: string }>("machines")
    .updateOne({ _id: attic?._id ?? "" }, { $set: { projects: offers, projectsKnown: true, at: new Date(), lastSeenAt: new Date() } });
  await page.goto("/machines");
  await expect(card(page, "attic")).toContainText("yes, in ~/code · 1 repository with no team");

  await page.goto("/");
  await page.getByRole("link", { name: "Start a project" }).click();
  await expect(page).toHaveURL(/\/new$/);
  // A Mac on an older factory is offered only what it reads.
  await expect(page.getByText("One on GitHub")).toHaveCount(0);
  await expect(page.getByText("attic runs an older factory, so it can't start from GitHub or take the team's rules from this form.")).toBeVisible();
  // The Mac is the form's first choice, and there to see with only one to choose.
  await expect(page.getByRole("heading", { name: "Which Mac runs it" })).toBeVisible();
  await expect(page.getByRole("radio", { name: /^attic/ })).toBeChecked();
  await expect(page.locator(".macs")).toContainText("older factory");
  await expect(page.locator(".mac-off")).toHaveCount(0);
  await expect(page.getByRole("group", { name: "Its aim", exact: true })).toHaveCount(0);
  // The key waits for the form; a name that's taken is said as it's typed.
  const send = page.getByRole("button", { name: "Start the project" });
  await expect(send).toBeDisabled();
  await expect(page.locator("#start-missing")).toHaveText("Needs a title, a short name, what should exist when the team is done and a folder.");
  await field("Title").fill("Shop");
  await expect(field("Short name")).toHaveValue("shop");
  await expect(page.getByText("There's a team named shop already.")).toBeVisible();
  // The short name and the new repository's folder follow the title until one is typed.
  await field("Title").fill("Shop two");
  await expect(field("Short name")).toHaveValue("shop-two");
  await expect(field("Folder")).toHaveValue("shop-two");
  await expect(page.getByText("~/code/shop-two-a6g")).toBeVisible();
  await field("What should exist when the team is done").fill("A shop that takes orders.\n\nIt ships to Canada.");
  // What's blank is said back as a choice.
  const recap = page.locator("dl.recap");
  await expect(recap).toContainText("none: it spends without a limit");
  await expect(recap).toContainText("attic's own login");
  await field("A day, in dollars").fill("20");
  await page.getByRole("button", { name: "Add default to the list" }).click();
  await expect(recap).toContainText("$20 a day");
  await expect(recap).toContainText("shop-two");
  await expect(send).toBeEnabled();
  await expect(page.locator("#start-missing")).toHaveCount(0);
  // A wrong code keeps what was typed.
  await page.getByRole("textbox", { name: /Code from your authenticator/ }).fill("000000");
  await send.click();
  // The page's own alert, not Next's route announcer (an alert too, since 16.4.5).
  await expect(page.locator("main").getByRole("alert")).toBeVisible();
  await expect(field("What should exist when the team is done")).toHaveValue("A shop that takes orders.\n\nIt ships to Canada.");
  await expect(field("Title")).toHaveValue("Shop two");
  expect(await graph.collection("controls").countDocuments({ team: "shop-two" })).toBe(0);

  await page.getByRole("textbox", { name: /Code from your authenticator/ }).fill(await freshCode(page, state().admin.totpURI));
  await send.click();
  await expect(page.locator(".toast")).toContainText("Asked attic to start Shop two.");
  // Said once, in a toast, then gone from the address.
  await expect(page).toHaveURL(/\/$/);
  const asked = await graph.collection("controls").findOne({ team: "shop-two", kind: "start" });
  expect(asked).toMatchObject({
    id: "k1",
    by: expect.stringMatching(/^web:s\d+$/),
    start: {
      machine: attic?._id,
      machineName: "attic",
      title: "Shop two",
      repo: { create: "shop-two" },
      goal: "A shop that takes orders.\n\nIt ships to Canada.",
      technical: true,
      limits: { daily: 20, weekly: null, total: null, unit: "usd" },
      use: ["default"],
    },
  });
  await expect.poll(() => accounts.collection("audit").findOne({ team: "shop-two", action: "project.asked", outcome: "ok" })).toBeTruthy();
  const starting = page.locator("#start-shop-two");
  await expect(starting.getByRole("heading", { name: "Shop two" })).toBeVisible();
  await expect(starting).toContainText("waiting for the Mac");
  await expect(starting).toContainText("attic looks every minute.");
  // The same name can't be asked for twice.
  await page.goto("/new");
  await field("Title").fill("Shop two");
  await expect(page.getByText("There's a team named shop-two already.")).toBeVisible();

  // The Mac says each step (lib/commands/projects.ts): the card follows.
  const mac = storeOver({ db: () => graph, close: async () => {} } as unknown as MongoClientLike, {
    name: "shop-two",
    tasks: { store: "mongo", database: state().a6gDatabase, lead: null },
  });
  for (const step of ["picked-up", "repository", "draft", "setup"] as const)
    await mac.controls.create(startingControl("shop-two", "attic", { of: "k1", step, problem: null }));
  await page.goto("/");
  await expect(starting).toContainText("setting the team up");
  await expect(starting).toContainText("A setup agent is finishing the team's rules.");
  await expect(starting.locator("ol.marks li.done")).toHaveCount(3);
  await expect(starting.locator("ol.marks li.now")).toContainText("Setup");
  // Under way, it can't be withdrawn; a Mac on an older factory can't be asked to stop it, and that's said.
  await expect(starting.getByRole("button", { name: /Withdraw/ })).toHaveCount(0);
  await expect(starting.getByRole("button", { name: "Stop…" })).toBeDisabled();
  await expect(starting).toContainText("attic runs an older factory, which can't stop a start.");

  // One that reads it is asked, with a code, once it's said what goes and what stays.
  await accounts
    .collection<{ _id: string }>("machines")
    .updateOne({ _id: attic?._id ?? "" }, { $set: { "projects.reads": ["stop"], at: new Date(), lastSeenAt: new Date() } });
  await page.setViewportSize({ width: 360, height: 740 });
  await page.reload();
  await starting.getByRole("button", { name: "Stop starting Shop two…" }).click();
  const stopping = page.getByRole("dialog", { name: "Stop starting Shop two" });
  await expect(stopping).toContainText("No team is registered");
  await expect(stopping).toContainText("What it has made stays");
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await stopping.getByRole("textbox", { name: /Code from your authenticator/ }).fill(await freshCode(page, state().admin.totpURI));
  await stopping.getByRole("button", { name: "Stop the start" }).click();
  await expect(page.locator(".toast")).toContainText("Asked attic to stop starting Shop two.");
  await page.setViewportSize({ width: 1280, height: 720 });
  await expect(starting).toContainText("stopping…");
  await expect(starting.getByRole("button", { name: /Stop/ })).toHaveCount(0);
  expect(await graph.collection("controls").findOne({ team: "shop-two", kind: "stop-start" })).toMatchObject({ of: "k1" });
  await mac.controls.create(
    startingControl("shop-two", "attic", {
      of: "k1",
      step: "failed",
      stoppedAt: "setup",
      calledOff: true,
      problem: "Stopped, as asked, and nothing is registered. What it had made is still on attic: the repository, ~/code/shop-two.",
      fix: "To carry on from where it stopped, on attic:",
      command: "a6g projects start shop-two",
    })
  );
  await page.reload();
  await expect(starting).toContainText("stopped, as asked");
  await expect(starting).toContainText("still on attic: the repository, ~/code/shop-two");
  await expect(starting.locator(".notice.error")).toHaveCount(0);
  await expect(starting.locator(".mac-error .whose")).toHaveText("From attic");
  await expect(starting.locator(".command code")).toHaveText("a6g projects start shop-two");
  // Carried on at the Mac.
  await mac.controls.create(startingControl("shop-two", "attic", { of: "k1", step: "check", problem: null }));

  // It stops: why, what the failing command said, what to do, and the command to run, each on its own.
  await mac.controls.create(
    startingControl("shop-two", "attic", {
      of: "k1",
      step: "failed",
      stoppedAt: "check",
      problem: "The setup didn't pass its check.",
      said: "gate.sh: typecheck failed",
      fix: "To finish the setup yourself, on attic:",
      command: "a6g init ~/code/shop-two --name shop-two",
    })
  );
  await page.reload();
  await expect(starting).toContainText("stopped");
  await expect(starting.locator("ol.marks li.stopped")).toContainText("Check");
  await expect(starting.locator(".mac-error .whose")).toHaveText("Error from attic");
  await expect(starting.locator(".mac-error .reason")).toHaveText("The setup didn't pass its check.");
  await expect(starting.locator(".mac-error .said")).toBeHidden();
  await starting.locator(".mac-error summary").click();
  await expect(starting.locator(".mac-error .said")).toHaveText("gate.sh: typecheck failed");
  await expect(starting.locator(".mac-error .said")).toBeVisible();
  await expect(starting).toContainText("To finish the setup yourself, on attic:");
  await expect(starting.locator(".command code")).toHaveText("a6g init ~/code/shop-two --name shop-two");
  // Asked again, the form opens with what that one said.
  await starting.getByRole("link", { name: "Ask again" }).click();
  await expect(page).toHaveURL(/\/new\?again=shop-two$/);
  await expect(field("Title")).toHaveValue("Shop two");
  await expect(field("Short name")).toHaveValue("shop-two");
  await expect(field("What should exist when the team is done")).toHaveValue("A shop that takes orders.\n\nIt ships to Canada.");
  await expect(field("A day, in dollars")).toHaveValue("20");
  // The folder it was making is there by now, before its first commit or after: that name's own, so it's asked for again.
  const machinesNow = accounts.collection<{ _id: string }>("machines");
  await machinesNow.updateOne({ _id: attic?._id ?? "" }, { $set: { "projects.repos": ["blog-engine", "shop-two"] } });
  await page.reload();
  await expect(field("Folder")).toHaveValue("shop-two");
  await expect(page.getByText("attic has a repository named shop-two already")).toHaveCount(0);
  await expect(page.getByText("or carries on with what the start before this one made there")).toBeVisible();
  await expect(send).toBeEnabled();
  // Under another name the folder follows it, and that one, typed, is someone's own.
  await field("Short name").fill("shop-three");
  await expect(field("Folder")).toHaveValue("shop-three");
  await field("Folder").fill("shop-two");
  await expect(page.getByText("attic has a repository named shop-two already")).toBeVisible();
  await expect(send).toBeDisabled();
  await machinesNow.updateOne({ _id: attic?._id ?? "" }, { $set: { "projects.repos": ["blog-engine"] } });
  // Cleared, it's gone from the page: a start with nothing in it.
  await page.goto("/");
  await starting.getByRole("button", { name: "Clear Shop two" }).click();
  await expect(page.locator(".toast")).toContainText("Cleared Shop two from this page.");
  await expect(page.locator("#start-shop-two")).toHaveCount(0);
  expect(await graph.collection("controls").findOne({ team: "shop-two", kind: "start" }, { sort: { at: -1 } })).toMatchObject({ start: null });

  // One the Mac hasn't picked up is taken back; an existing repository is chosen from the Mac's own.
  await page.goto("/new");
  await field("Title").fill("Blog engine");
  await field("What should exist when the team is done").fill("Posts, tags and a feed.");
  await page.getByText("One already on this Mac").click();
  // None is picked for them.
  await expect(page.getByRole("combobox", { name: "Repository" })).toHaveValue("");
  await expect(page.locator("#start-missing")).toHaveText("Needs a repository.");
  await page.getByRole("combobox", { name: "Repository" }).selectOption("blog-engine");
  await page.getByText("The team chooses").click();
  await page.getByRole("textbox", { name: /Code from your authenticator/ }).fill(await freshCode(page, state().admin.totpURI));
  await page.getByRole("button", { name: "Start the project" }).click();
  await expect(page.locator(".toast")).toContainText("Asked attic to start Blog engine.");
  expect(await graph.collection("controls").findOne({ team: "blog-engine", kind: "start" })).toMatchObject({
    start: { repo: { existing: "blog-engine" }, technical: false, limits: null, use: [] },
  });
  // Its Mac is at another by then: this one says it waits its turn, and behind which.
  const garden = storeOver({ db: () => graph, close: async () => {} } as unknown as MongoClientLike, {
    name: "garden",
    tasks: { store: "mongo", database: state().a6gDatabase, lead: null },
  });
  const before = (asked?.["start"] ?? {}) as StartAsk;
  await garden.controls.create(startControl("garden", "web:s1", { ...before, title: "Garden", repo: { create: "garden" } }));
  await garden.controls.create(startingControl("garden", "attic", { of: "k1", step: "setup", problem: null }));
  await page.goto("/");
  const waiting = page.locator("#start-blog-engine");
  await expect(waiting).toContainText("waiting its turn");
  await expect(waiting).toContainText("It waits behind Garden on attic, which sets up one project at a time. It starts by itself once that's done.");
  await page.goto("/new");
  await expect(
    page.getByText("attic sets up one project at a time, and has Garden, then Blog engine to do first. It picks this up by itself after that,")
  ).toBeVisible();
  // The new pages fit a phone's width, with projects being started on them.
  await page.setViewportSize({ width: 360, height: 740 });
  for (const path of ["/", "/new", "/machines"]) {
    await page.goto(path);
    await expect(page.getByRole("heading", { level: 1 }).first(), path).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), path).toBeLessThanOrEqual(0);
  }
  await page.setViewportSize({ width: 1280, height: 720 });
  await graph.collection("controls").deleteMany({ team: "garden" });
  await graph.collection<{ _id: string }>("counters").deleteMany({ _id: "garden:controls" });
  await page.goto("/");
  await page.locator("#start-blog-engine").getByRole("button", { name: "Withdraw Blog engine" }).click();
  await expect(page.locator(".toast")).toContainText("Withdrawn: attic won't start Blog engine.");
  await expect(page.getByRole("heading", { name: /^Being started/ })).toHaveCount(0);
  expect(await accounts.collection("audit").countDocuments({ action: "project.withdrawn", outcome: "ok" })).toBe(2);

  // Only an admin asks: a member has no such page, and no key to it.
  const other = await newPage(browser, { storageState: memberSession });
  await other.page.goto("/");
  await expect(other.page.getByRole("link", { name: "Start a project" })).toHaveCount(0);
  await other.page.goto("/new");
  await expect(other.page.getByRole("heading", { name: "Not found" })).toBeVisible();
  await other.context.close();

  // As it was: the Mac starts no projects, and nothing of these two is left.
  await accounts.collection<{ _id: string }>("machines").updateOne({ _id: attic?._id ?? "" }, { $unset: { projects: "", projectsKnown: "" } });
  for (const name of ["controls", "stakeholders"]) await graph.collection(name).deleteMany({ team: { $in: ["shop-two", "blog-engine"] } });
  await graph
    .collection<{ _id: string }>("counters")
    .deleteMany({ _id: { $in: ["shop-two:controls", "shop-two:stakeholders", "blog-engine:controls", "blog-engine:stakeholders"] } });
});

test("the admin starts a project from someone else's GitHub repository, with the team's rules chosen and set up to wait; the card says what the Mac did", async () => {
  const { page } = admin;
  const { graph, accounts } = await databases();
  const field = (name: string | RegExp) => page.getByRole("textbox", { name, exact: typeof name === "string" });
  const machines = accounts.collection<{ _id: string }>("machines");
  const attic = await machines.findOne({ name: "attic" });
  const offers = { dir: "~/code", repos: ["blog-engine"], subscriptions: [{ name: "default", percent: 41 }] };
  // The Mac reads the newer choices, but isn't signed in to GitHub: the GitHub choices wait for it.
  await machines.updateOne(
    { _id: attic?._id ?? "" },
    { $set: { projects: { ...offers, github: null }, projectsKnown: true, at: new Date(), lastSeenAt: new Date() } }
  );
  await page.goto("/new");
  await expect(page.getByRole("radio", { name: /One on GitHub/ })).toBeDisabled();
  await expect(page.getByText("Needs attic signed in to GitHub (gh auth login).").first()).toBeVisible();
  await page.goto("/machines");
  await expect(card(page, "attic")).toContainText("Not signed in to GitHub: on it, gh auth login");

  // It takes no order for some roles alone until its version says it reads one.
  await page.goto("/new");
  await expect(page.getByText("attic runs an older factory, which takes one order for every role.")).toBeVisible();
  const two = [...offers.subscriptions, { name: "spare", percent: 5 }];
  await machines.updateOne(
    { _id: attic?._id ?? "" },
    { $set: { projects: { ...offers, subscriptions: two, github: "octocat", reads: ["stop", "roles"] } } }
  );
  await page.goto("/machines");
  await expect(card(page, "attic")).toContainText("On GitHub as octocat");
  await page.goto("/new");
  await expect(page.locator(".macs")).toContainText("on GitHub as octocat");
  await field("Title").fill("Hello");
  await field("What should exist when the team is done").fill("Say hello in French too.");
  await page.getByRole("radio", { name: /One on GitHub/ }).check();
  await field("Repository on GitHub").fill("https://github.com/someone/hello.git");
  await expect(page.locator("#github-hint")).toContainText(
    "Not octocat's. When attic picks this up it asks GitHub: if octocat can push to it, it's cloned; if not, it's forked to octocat/hello first and the fork is cloned."
  );
  // Someone else's code: the key waits for the tick.
  const send = page.getByRole("button", { name: "Start the project" });
  await expect(send).toBeDisabled();
  await expect(page.locator("#start-missing")).toContainText("your word that you trust its code");
  await page.getByRole("checkbox", { name: /I trust/ }).check();
  await page.getByRole("textbox", { name: /^Base branch/ }).fill("develop");
  // The team's rules, each with the safer default until chosen.
  await expect(page.getByRole("radio", { name: /^A finish line/ })).toBeChecked();
  await expect(page.getByRole("radio", { name: /^I do/ })).toBeChecked();
  await expect(page.getByRole("radio", { name: "Balanced" })).toBeChecked();
  await expect(page.getByRole("radio", { name: /^Push its branch and open a pull request/ })).toBeChecked();
  await expect(page.getByText("Into develop, for you to merge. On a fork, both go to the fork, never the original.")).toBeVisible();
  await page.getByRole("radio", { name: /^In cycles/ }).check();
  await expect(field("What it should work toward")).toHaveValue("Say hello in French too.");
  await page.getByRole("radio", { name: /^The team's approver/ }).check();
  // One order for everyone; the planner's own is folded under it.
  await page.getByRole("button", { name: "Add default to the list" }).click();
  await expect(page.getByRole("group", { name: "The planner's" })).toBeHidden();
  await page.getByText("Another for some roles").click();
  await page.getByRole("button", { name: "Add spare to the planner's list" }).click();
  await expect(page.locator("dl.recap")).toContainText("default; the planner on spare");
  await page.getByText("Hands-off", { exact: true }).click();
  await page.getByRole("radio", { name: /^Set it up, then wait for me/ }).check();
  const recap = page.locator("dl.recap");
  await expect(recap).toContainText("someone/hello, cloned if octocat can push to it, or forked to octocat/hello (the Mac checks), into ~/code/hello");
  await expect(recap).toContainText("you approve the stack first; its approver approves up to medium, you the rest; asks you: hands-off");
  await expect(recap).toContainText("in cycles");
  await expect(recap).toContainText("pushes a6g/next to someone/hello, or the fork octocat/hello, with a pull request into develop");
  await expect(page.getByText("needed to start")).toHaveCount(0);
  await page.getByRole("textbox", { name: /Code from your authenticator/ }).fill(await freshCode(page, state().admin.totpURI));
  await page.getByRole("button", { name: "Set up the project" }).click();
  await expect(page.locator(".toast")).toContainText("Asked attic to start Hello.");
  expect(await graph.collection("controls").findOne({ team: "hello", kind: "start" })).toMatchObject({
    start: {
      repo: { github: "someone/hello" },
      trusted: true,
      base: "develop",
      mode: "cycles",
      approval: "thresholds",
      push: "pull-request",
      level: "hands-off",
      hold: true,
      use: ["default"],
      roles: { planner: ["spare"] },
    },
  });
  await expect
    .poll(() => accounts.collection("audit").findOne({ team: "hello", action: "project.asked", outcome: "ok" }))
    .toMatchObject({
      detail: "on attic, from GitHub someone/hello, on default, its planner on spare, to wait once set up",
    });

  // What the Mac did, as it says it: forked, then set up and waiting.
  const starting = page.locator("#start-hello");
  await expect(starting).toContainText("from GitHub someone/hello");
  const mac = storeOver({ db: () => graph, close: async () => {} } as unknown as MongoClientLike, {
    name: "hello",
    tasks: { store: "mongo", database: state().a6gDatabase, lead: null },
  });
  const forked = "Forked someone/hello to octocat/hello: octocat can't push to the original. Its pull requests go to the fork.";
  await mac.controls.create(startingControl("hello", "attic", { of: "k1", step: "picked-up", problem: null }));
  await mac.controls.create(startingControl("hello", "attic", { of: "k1", step: "repository", problem: null }));
  await mac.controls.create(startingControl("hello", "attic", { of: "k1", step: "draft", problem: null, note: forked }));
  await page.reload();
  await expect(starting.locator(".notes")).toHaveText(forked);
  await mac.controls.create(
    startingControl("hello", "attic", {
      of: "k1",
      step: "started",
      problem: null,
      note: "Set up, and waiting for you: resume it from its overview when you're ready.",
    })
  );
  await page.reload();
  await expect(starting).toContainText("set up, waiting for you");
  await expect(starting).toContainText("Set up and checked, and paused as you asked: nothing runs or spends until you resume it.");
  await expect(starting.getByRole("link", { name: "Open to resume" })).toHaveAttribute("href", "/t/hello");
  await expect(starting.locator("ol.marks li.held")).toContainText("Waiting");
  await expect(starting.locator("ol.marks li.done")).toHaveCount(5);
  await expect(starting.locator(".notes li")).toHaveCount(1);

  // As it was.
  await machines.updateOne({ _id: attic?._id ?? "" }, { $unset: { projects: "", projectsKnown: "" } });
  for (const name of ["controls", "stakeholders"]) await graph.collection(name).deleteMany({ team: "hello" });
  await graph.collection<{ _id: string }>("counters").deleteMany({ _id: { $in: ["hello:controls", "hello:stakeholders"] } });
});

test("the admin chooses which of their Macs starts a project: each linked one is there, one that can't be asked with why and what to run", async () => {
  const { page } = admin;
  const { graph, accounts } = await databases();
  const field = (name: string) => page.getByRole("textbox", { name, exact: true });
  const mac = (name: string) => page.getByRole("radio", { name: new RegExp(`^${name}`) });
  const machines = accounts.collection<{ _id: string }>("machines");
  const attic = await machines.findOne({ name: "attic" });
  if (!attic) throw new Error("no attic");
  const offers = { dir: "~/code", repos: ["blog-engine"], subscriptions: [{ name: "default", percent: 41 }], github: "octocat" };
  const now = { at: new Date(), lastSeenAt: new Date() };
  // Three more of theirs: two that start projects, one of them asleep since yesterday, and one linked that never reported.
  const more = (n: number, name: string, fields: object) => ({
    ...attic,
    ...now,
    _id: `m${String(n).repeat(24)}`,
    name,
    tokenHash: `e2e-${name}`,
    teams: [],
    ...fields,
  });
  await machines.insertMany([
    more(1, "loft", { projects: offers, projectsKnown: true }),
    more(2, "cellar", {
      projects: { ...offers, dir: "~/work", repos: ["notes"], subscriptions: [], github: null },
      projectsKnown: true,
      at: new Date(Date.now() - 86_400_000),
    }),
    more(3, "shed", { projects: null, projectsKnown: false, at: null }),
  ]);
  await machines.updateOne({ _id: attic._id }, { $set: { projects: null, projectsKnown: true, ...now } });
  await page.goto("/new");
  // The one that reports is chosen at first; the other's a click away, and says it's asleep.
  await expect(page.getByText("2 of your Macs can be asked")).toBeVisible();
  await expect(mac("loft")).toBeChecked();
  await expect(mac("cellar")).toBeEnabled();
  await expect(page.locator(".macs label").filter({ hasText: "cellar" })).toContainText("not reporting");
  // Those that can't be asked are there, each with its reason: never left out.
  await expect(page.getByText("2 more are linked, but can't be asked yet")).toBeVisible();
  await expect(mac("attic")).toBeDisabled();
  await expect(mac("shed")).toBeDisabled();
  const off = (name: string) => page.locator(".mac-off").filter({ hasText: name });
  await expect(off("shed")).toContainText("no report yet");
  await expect(off("attic")).toContainText("it hasn't been told that it may start projects");

  // Another Mac: what the form offers is that one's, and nothing picked from the first is carried over.
  await field("Title").fill("Shop three");
  await field("What should exist when the team is done").fill("A shop.");
  await page.getByText("One already on this Mac").click();
  await page.getByRole("combobox", { name: "Repository" }).selectOption("blog-engine");
  await page.getByRole("button", { name: "Add default to the list" }).click();
  const recap = page.locator("dl.recap");
  await expect(recap).toContainText("loft");
  await mac("cellar").check();
  await expect(recap).toContainText("cellar's own login");
  await expect(page.getByRole("combobox", { name: "Repository" })).toHaveValue("");
  await page.getByRole("combobox", { name: "Repository" }).selectOption("notes");
  await expect(page.getByRole("radio", { name: /One on GitHub/ })).toBeDisabled();
  await expect(page.getByText("cellar hasn't reported for a quarter of an hour.")).toBeVisible();
  await expect(field("Title")).toHaveValue("Shop three");

  // What to run on the attic; once it has, it's a choice here by itself, with what was typed still there. It runs a team
  // from the task database already, so it isn't asked to connect to it again.
  await off("attic").getByText("How to turn it on").click();
  await expect(off("attic").locator(".command code")).toHaveText(["mkdir -p ~/code && a6g connect app --projects ~/code && a6g connect app --test"]);
  await machines.updateOne({ _id: attic._id }, { $set: { projects: offers, ...now } });
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(mac("attic")).toBeEnabled();
  await expect(page.getByText("3 of your Macs can be asked")).toBeVisible();
  await expect(mac("cellar")).toBeChecked();
  await expect(field("Title")).toHaveValue("Shop three");
  await expect(field("What should exist when the team is done")).toHaveValue("A shop.");

  // The ask goes to the one chosen.
  await page.getByRole("textbox", { name: /Code from your authenticator/ }).fill(await freshCode(page, state().admin.totpURI));
  await page.getByRole("button", { name: "Start the project" }).click();
  await expect(page.locator(".toast")).toContainText("Asked cellar to start Shop three.");
  expect(await graph.collection("controls").findOne({ team: "shop-three", kind: "start" })).toMatchObject({
    start: { machine: `m${"2".repeat(24)}`, machineName: "cellar", repo: { existing: "notes" }, use: [] },
  });
  // It stopped once the team's checkout was beside the repository, which the Mac doesn't offer any more: asked again, it's
  // still that one, never the Mac's first; and the Mac, linked again as another since, is the same by its name.
  const said = storeOver({ db: () => graph, close: async () => {} } as unknown as MongoClientLike, {
    name: "shop-three",
    tasks: { store: "mongo", database: state().a6gDatabase, lead: null },
  });
  await said.controls.create(startingControl("shop-three", "cellar", { of: "k1", step: "failed", stoppedAt: "setup", problem: "It stopped." }));
  const cellar = await machines.findOneAndDelete({ name: "cellar" });
  await machines.insertOne({ ...cellar, _id: `m${"4".repeat(24)}`, projects: { ...offers, dir: "~/work", repos: ["archive"], github: null } } as never);
  await page.goto("/new?again=shop-three");
  await expect(mac("cellar")).toBeChecked();
  await expect(page.getByText("can't be asked to start projects now")).toHaveCount(0);
  await expect(page.getByRole("combobox", { name: "Repository" })).toHaveValue("notes");
  // Under another name nothing of it is this one's: the field is empty, and says why.
  await field("Short name").fill("shop-four");
  await expect(page.getByRole("combobox", { name: "Repository" })).toHaveValue("");
  await expect(page.getByText("cellar doesn't offer notes any more")).toBeVisible();
  await page.goto("/");
  await page.locator("#start-shop-three").getByRole("button", { name: "Clear Shop three" }).click();
  await expect(page.locator(".toast")).toContainText("Cleared");

  // From a Mac's own card, the form opens with that Mac chosen; for one that can't be asked, it says so.
  await page.goto("/machines");
  await card(page, "cellar").getByRole("link", { name: "Start one" }).click();
  await expect(page).toHaveURL(/\/new\?machine=m4+$/);
  await expect(mac("cellar")).toBeChecked();
  await page.goto(`/new?machine=m${"3".repeat(24)}`);
  await expect(page.getByText("shed can't be asked to start projects now, so this is set to attic.")).toBeVisible();
  // Someone's code is trusted on the Mac shown. The one it was opened for reports while they type: it's offered, and the
  // form stays as it is until they take it, which trusts nothing there.
  await page.getByText("One on GitHub").click();
  await field("Repository on GitHub").fill("someone-else/port");
  await page.locator("#start-trusted input").check();
  await off("shed").getByText("How to get it reporting").click();
  await machines.updateOne({ _id: `m${"3".repeat(24)}` }, { $set: { projects: offers, projectsKnown: true, at: new Date() } });
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(page.getByText("shed can be asked to start projects now. This is still set to attic.")).toBeVisible();
  await expect(mac("attic")).toBeChecked();
  await expect(page.locator("#start-trusted input")).toBeChecked();
  await page.getByRole("button", { name: "Use shed" }).click();
  await expect(mac("shed")).toBeChecked();
  await expect(page.locator("#start-trusted input")).not.toBeChecked();
  await mac("loft").check();
  await expect(page.getByText("shed can be asked to start projects now")).toHaveCount(0);

  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto("/new");
  await page.getByText("Use a Mac that isn't listed").click();
  await expect(page.getByText(/^a6g setup --url /)).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await page.setViewportSize({ width: 1280, height: 720 });

  // As it was.
  await machines.deleteMany({ name: { $in: ["loft", "cellar", "shed"] } });
  await machines.updateOne({ _id: attic._id }, { $unset: { projects: "", projectsKnown: "" } });
  for (const name of ["controls", "stakeholders"]) await graph.collection(name).deleteMany({ team: "shop-three" });
  await graph.collection<{ _id: string }>("counters").deleteMany({ _id: { $in: ["shop-three:controls", "shop-three:stakeholders"] } });
});

test("an admin session without its second factor is refused every admin page and action", async ({ browser }) => {
  // The admin adds a passkey, on an authenticator that can verify them (a PIN or biometrics).
  const { page } = admin;
  const cdp = await admin.context.newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  const KEY = {
    protocol: "ctap2",
    transport: "internal",
    hasResidentKey: true,
    hasUserVerification: true,
    isUserVerified: true,
    automaticPresenceSimulation: true,
  } as const;
  const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", { options: KEY });
  await page.goto("/account");
  await page.getByLabel("Name it").fill("Test key");
  await page.getByRole("button", { name: "Add a passkey" }).click();
  await expect(page.getByRole("button", { name: "Remove Test key" })).toBeVisible();
  const { credentials } = await cdp.send("WebAuthn.getCredentials", { authenticatorId });
  expect(credentials).toHaveLength(1);

  // The same passkey, from a browser that asks the authenticator not to verify the person (a client the server can't
  // trust to ask): the assertion has no UV flag, so the session has no second factor.
  const unverified = await newPage(browser);
  const cdp2 = await unverified.context.newCDPSession(unverified.page);
  await cdp2.send("WebAuthn.enable");
  const second = await cdp2.send("WebAuthn.addVirtualAuthenticator", { options: KEY });
  await cdp2.send("WebAuthn.addCredential", { authenticatorId: second.authenticatorId, credential: credentials[0]! });
  await unverified.page.route("**/api/auth/passkey/generate-authenticate-options*", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), userVerification: "discouraged" } });
  });
  await unverified.page.goto("/sign-in");
  await signInWith(unverified.page, "Passkey");
  await unverified.page.getByRole("button", { name: "Sign in with a passkey" }).click();
  await expect(unverified.page).toHaveURL(/\/second-factor$/);
  await expect(unverified.page.getByRole("heading", { name: "Enter your authenticator's code" })).toBeVisible();
  for (const path of ["/", "/machines", "/machines/link", "/t/shop/proposals", "/t/shop/decided", "/t/shop/agreement", "/admin/people", "/account"]) {
    await unverified.page.goto(path);
    await expect(unverified.page, path).toHaveURL(/\/second-factor$/);
  }

  // Its server actions are refused, and nothing changes.
  const { untouched } = state().proposals;
  const decide = await actionIdOn(page, "/t/shop/proposals");
  const { graph } = await databases();
  const response = await unverified.page.request.post("/t/shop/proposals", {
    multipart: { [decide]: "", team: "shop", id: untouched, decision: "approve", text: "" },
    headers: { origin: state().baseURL },
    maxRedirects: 0,
  });
  await expect.poll(() => refusalOf("task.decided")).toContain("Enter your authenticator's code first.");
  expect(await graph.collection("tasks").findOne({ _id: `shop:${untouched}` as never })).toMatchObject({ status: "proposed", approval: null });
  // Nor can it raise itself: no new passkeys or backup codes over HTTP.
  for (const [method, path] of [
    ["GET", "/api/auth/passkey/generate-register-options"],
    ["POST", "/api/auth/two-factor/generate-backup-codes"],
  ] as const) {
    const refused = await unverified.page.request.fetch(path, {
      method,
      data: method === "POST" ? { password: "x" } : undefined,
      headers: { origin: state().baseURL },
    });
    expect(refused.status(), path).toBe(403);
  }
  // The passkey as it is now, its signature counter past the one the server has seen (an older one reads as a clone).
  const [used] = (await cdp2.send("WebAuthn.getCredentials", { authenticatorId: second.authenticatorId })).credentials;
  await unverified.context.close();

  // When the authenticator verifies them, the passkey is a second factor.
  const verified = await newPage(browser);
  const cdp3 = await verified.context.newCDPSession(verified.page);
  await cdp3.send("WebAuthn.enable");
  const third = await cdp3.send("WebAuthn.addVirtualAuthenticator", { options: KEY });
  await cdp3.send("WebAuthn.addCredential", { authenticatorId: third.authenticatorId, credential: used! });
  await verified.page.goto("/sign-in");
  await signInWith(verified.page, "Passkey");
  await verified.page.getByRole("button", { name: "Sign in with a passkey" }).click();
  await expect(verified.page.getByRole("heading", { name: "Teams", exact: true })).toBeVisible();
  await verified.page.goto("/t/shop/proposals");
  await expect(verified.page.getByRole("heading", { name: "Yours to approve" })).toBeVisible();
  await verified.context.close();
});

test(`a person sends at most 20 requests a day`, async ({ browser }) => {
  const { context, page } = await newPage(browser);
  await signInByLink(page, state().busy);
  for (let n = 1; n <= 20; n++) {
    await page.goto("/t/shop/requests");
    await page.getByLabel("Title").fill(`Idea ${n}`);
    await page.getByRole("button", { name: "Send the request" }).click();
    await expect(page.getByRole("status")).toContainText("Request sent");
  }
  await page.goto("/t/shop/requests");
  await page.getByLabel("Title").fill("Idea 21");
  await page.getByLabel("What you need, and why").fill("Kept when it's refused.");
  await page.getByRole("button", { name: "Send the request" }).click();
  await expect(page.locator("main").getByRole("alert")).toContainText("You've sent 20 requests and suggestions today");
  // What was typed is still there.
  await expect(page.getByLabel("Title")).toHaveValue("Idea 21");
  await expect(page.getByLabel("What you need, and why")).toHaveValue("Kept when it's refused.");
  const { graph } = await databases();
  expect(await graph.collection("requests").countDocuments({ team: "shop", title: /^Idea / })).toBe(20);
  await context.close();
});

// A direction proposal as a6g direction raise leaves one (lib/tasks/direction.ts): drafted, with the operator.
const PROPOSAL_DRAFT = {
  kind: "expand" as const,
  headline: "Let a group order together and pay once",
  now: "The shop sells to one customer at a time.",
  becomes: "The shop sells to customers alone or as a group that pays once.",
  why: [
    { ground: "A third of last month's requests ask to order for others", source: "requests r4, r9" },
    { ground: "Checkout is done and verified for one customer", source: "the Checkout journey" },
  ],
  opportunities: [{ what: "Group orders", who: "offices that order lunch together", evidence: "requests r4, r9", size: "M" as const }],
  risks: [
    { what: "Ship to Canada waits a cycle longer", likelihood: "high" as const, impact: "medium" as const, mitigation: "the smaller step first" },
    { what: "Payments split between people", likelihood: "medium" as const, impact: "high" as const, mitigation: "one payer per group" },
  ],
  first: [{ title: "Order for a group", does: "lets one person order for others and pay once" }],
  cost: "two journeys, about twelve tasks",
  smaller: { what: "Order for yourself and one other", becomes: "The shop sells to a customer and one other on one order." },
  sources: ["requests r4, r9", "the Checkout journey"],
  by: "innovator",
  at: "2026-11-29T09:00:00.000Z",
};
const proposalTask = (id: string): Task => {
  const options = [`Scope increase: ${PROPOSAL_DRAFT.headline}`, `The smaller step: ${PROPOSAL_DRAFT.smaller.what}`, "Keep going as now"];
  return {
    ...newTask({ team: "shop", by: "operator", title: `Direction proposal: ${PROPOSAL_DRAFT.headline}`, kind: "direction", status: "question" }),
    id,
    version: 1,
    proposal: { trigger: "thin", why: "the ideas queue ran thin", focus: null, draft: PROPOSAL_DRAFT, business: null, answer: null },
    ask: {
      reason: "the proposal",
      recommendation: "(b) the smaller step: it tests groups for a cycle's cost",
      headline: PROPOSAL_DRAFT.headline,
      options,
      by: "planner",
      at: "2026-11-29T09:30:00.000Z",
      topic: "direction",
      stakes: "high",
      confidence: "medium",
    },
  } as Task;
};

test("the graph draws only the queue when asked, each journey saying how many of its tasks are queued, and back", async () => {
  const { page } = admin;
  await page.goto("/t/shop/graph");
  const shows = page.getByRole("navigation", { name: "What the graph shows" });
  await expect(shows.getByRole("link", { name: "All work" })).toHaveAttribute("aria-current", "page");
  const queuedLink = shows.getByRole("link", { name: /^Queued/ });
  // How many is said once, in the line under the links.
  const count = Number((await page.locator(".queue-note").textContent())?.match(/(\d+) features? queued/)?.[1] ?? "0");
  expect(count).toBeGreaterThan(0);
  await expect(page.getByText(`${count === 1 ? "1 feature" : `${count} features`} queued to be built`)).toBeVisible();
  await queuedLink.click();
  await expect(page).toHaveURL(/\/t\/shop\/graph\?show=queued$/);
  await expect(shows.getByRole("link", { name: /^Queued/ })).toHaveAttribute("aria-current", "page");
  // Only the queue: each card on the top level says how many of its tasks are queued, and they add up to the count.
  const drawing = page.locator(".level-graph");
  await expect(drawing.locator('.react-flow__node[data-id="none"]')).toContainText(/\d+ of \d+ tasks queued/);
  const said = (await drawing.locator(".react-flow__node").allTextContents()).flatMap((text) =>
    [...text.matchAll(/(\d+) of \d+ tasks queued/g)].map((m) => Number(m[1]))
  );
  expect(said.reduce((sum, n) => sum + n, 0)).toBe(count);
  // The work under way is drawn with it, at work: its journey's card wears Claude's asterisk, as the key's "at work now"
  // does. Inside, the task under way, and the task done last before it, faded, with when and what it leads into.
  await expect(page.locator(".queue-note")).toContainText(/^\d+ in progress, and \d+ features? queued to be built/);
  await expect(page.locator(".graph-key li").filter({ hasText: "at work now" }).locator(".px-spark")).toHaveCount(1);
  await expect(page.locator(".graph-key")).toContainText("Done last before it");
  const checkout = drawing.locator(".react-flow__node").filter({ hasText: "#1 Checkout" });
  await expect.poll(() => sparkOn(checkout)).toBe(true);
  await expect(checkout).toContainText(/\d+ of \d+ tasks queued · 1 in progress/);
  await checkout.dblclick();
  const saving = drawing.locator(".react-flow__node").filter({ hasText: "Save the card for next time" });
  await expect.poll(() => sparkOn(saving)).toBe(true);
  const paid = drawing.locator(".react-flow__node").filter({ hasText: "Pay by card" });
  await expect(paid).toContainText(/done (just now|\d+ (min|h|d) ago) · leads into #\d+/);
  // Hovered, it's clearer: read it away from the pointer.
  await page.mouse.move(0, 0);
  await expect(paid.locator(".as-node")).toHaveCSS("opacity", "0.5");
  await expect(saving.locator(".as-node")).toHaveCSS("opacity", "1");
  await shows.getByRole("link", { name: "All work" }).click();
  await expect(page).toHaveURL(/\/t\/shop\/graph$/);
  await expect(drawing.getByText(/tasks queued/)).toHaveCount(0);
  // The Overview's small graph links to it too.
  await page.goto("/t/shop");
  await expect(page.getByRole("link", { name: `${count === 1 ? "1 feature" : `${count} features`} queued →` })).toHaveAttribute(
    "href",
    "/t/shop/graph?show=queued"
  );
});

test("a direction proposal stands out on every page of the team, and the operator's answer puts it in force", async () => {
  const { page } = admin;
  const { graph } = await databases();
  await graph.collection("tasks").insertOne({ _id: "shop:930" as never, ...proposalTask("930") });
  try {
    // At the top right of every page, and first on the Overview.
    await page.goto("/t/shop");
    const key = page.getByRole("link", { name: `Review the direction proposal: ${PROPOSAL_DRAFT.headline}` });
    await expect(key).toBeVisible();
    await expect(key).toHaveAttribute("href", "/t/shop/direction/930");
    const card = page.getByRole("region", { name: "Direction proposal" });
    await expect(card.getByText(PROPOSAL_DRAFT.headline)).toBeVisible();
    await expect(card.getByText("Scope increase")).toBeVisible();
    await expect(card.getByText("1 opportunity · 2 risks")).toBeVisible();
    await page.goto("/t/shop/board");
    await expect(page.getByRole("link", { name: `Review the direction proposal: ${PROPOSAL_DRAFT.headline}` })).toBeVisible();
    // In the graph's corner, and its first journeys drawn dashed beside the journeys there are.
    await page.goto("/t/shop/graph");
    await expect(page.getByRole("region", { name: "Direction proposal" })).toBeVisible();
    await page.getByRole("navigation", { name: "What the graph shows" }).getByRole("link", { name: "With the proposal" }).click();
    await expect(page.locator('.level-graph .react-flow__node[data-id="proposed:930:0"]')).toContainText("Proposed: Order for a group");
    // First on Waiting on you, as a card to review rather than a question to answer there.
    await page.goto("/t/shop/inbox");
    await expect(page.getByRole("region", { name: "Direction proposal" }).getByRole("link", { name: "Review the proposal" })).toHaveAttribute(
      "href",
      "/t/shop/direction/930"
    );
    await expect(page.locator("#task-930")).toHaveCount(0);

    // Its review: the direction today and proposed, what changes marked; why now; opportunities and risks; the first
    // journeys; the answer.
    await page.goto("/t/shop/direction/930");
    await expect(page.getByRole("heading", { level: 2, name: PROPOSAL_DRAFT.headline })).toBeVisible();
    for (const name of [
      "The direction, today and proposed",
      "Why now",
      "Opportunities 1",
      "Risks 2",
      "What it would build first",
      "Your answer",
      "Sources",
    ])
      await expect(page.getByRole("heading", { name, exact: true })).toBeVisible();
    await expect(page.locator(".direction-diff del").first()).toBeVisible();
    await expect(page.locator(".direction-diff ins").first()).toBeVisible();
    await expect(page.getByText("What the current plan loses")).toBeVisible();
    await expect(page.getByText("(b) the smaller step: it tests groups for a cycle's cost")).toBeVisible();
    // Choosing the smaller step puts its wording in; accepting the whole move puts the proposal's back.
    const wording = page.getByRole("textbox", { name: /^The direction from now on/ });
    await expect(wording).toHaveValue(PROPOSAL_DRAFT.becomes);
    await page.getByRole("radio", { name: /Accept the smaller step/ }).check();
    await expect(wording).toHaveValue(PROPOSAL_DRAFT.smaller.becomes);
    await page.getByRole("radio", { name: /^Accept it/ }).check();
    await expect(wording).toHaveValue(PROPOSAL_DRAFT.becomes);
    // In the operator's own words; signed in is enough, no authenticator code.
    await wording.fill("The shop sells to customers alone or as a group, one of them paying.");
    await page.getByRole("button", { name: "Accept it" }).click();
    await expect(page.getByText("Accepted. It's in force now")).toBeVisible();
    const task = (await graph.collection("tasks").findOne({ _id: "shop:930" as never })) as unknown as Task;
    expect(task.status).toBe("approved");
    expect(task.proposal?.answer).toMatchObject({ verdict: "accept", wording: "The shop sells to customers alone or as a group, one of them paying." });
    expect(task.history.at(-1)?.what).toMatch(/^question → approved: their answer took \(a\) Accepted\./);
    // The key is a quiet one again, and the Overview says it's in force.
    await page.goto("/t/shop");
    await expect(page.getByRole("link", { name: "Direction for shop" })).toBeVisible();
    await expect(page.getByRole("region", { name: "Direction proposal" }).getByText("In force now")).toBeVisible();
  } finally {
    await graph.collection("tasks").deleteOne({ _id: "shop:930" as never });
  }
});

test("the operator asks for a direction proposal from the Direction page; a member reads it and can't answer", async () => {
  const { page } = admin;
  const { graph } = await databases();
  await page.goto("/t/shop/direction");
  await expect(page.getByRole("heading", { level: 2, name: "Direction" })).toBeVisible();
  // Shop works to a finish line: it proposes only when the operator asks.
  await expect(page.getByText("Proposals on this team: only when the operator asks for one")).toBeVisible();
  await page.getByLabel(/A focus/).fill("offices that order together");
  await page.getByRole("button", { name: "Ask for a direction proposal" }).click();
  await expect(page.getByText(/^Asked for \(#\d+\)\. The planner starts the innovator on it/)).toBeVisible();
  const asked = (await graph.collection("tasks").findOne({ team: "shop", kind: "direction" })) as unknown as Task | null;
  try {
    expect(asked?.status).toBe("researching");
    expect(asked?.proposal).toMatchObject({ trigger: "asked", focus: "offices that order together", draft: null });
    await page.goto("/t/shop/direction");
    await expect(page.getByText(`#${asked?.id} is being researched`)).toBeVisible();
    await expect(page.getByRole("button", { name: "Ask for a direction proposal" })).toHaveCount(0);
    // A member sees the page and the proposal's review once it's drafted, without the answer.
    await graph.collection("tasks").insertOne({ _id: "shop:931" as never, ...proposalTask("931"), status: "question" });
    const { context, page: theirs } = await newPage(admin.context.browser()!, { storageState: memberSession });
    await theirs.goto("/t/shop/direction/931");
    await expect(theirs.getByRole("heading", { level: 2, name: PROPOSAL_DRAFT.headline })).toBeVisible();
    await expect(theirs.getByText("The operator answers it; the team goes on as it is meanwhile.")).toBeVisible();
    await expect(theirs.getByRole("button", { name: "Accept it" })).toHaveCount(0);
    await context.close();
  } finally {
    await graph.collection("tasks").deleteMany({ team: "shop", kind: "direction" });
  }
});

test("the admin stops a team and interrupts its work, after a dialog that says what it does, and reads what its Mac stopped", async () => {
  const { page } = admin;
  const { graph, accounts } = await databases();
  const controls = async (): Promise<Control[]> =>
    inOrder((await graph.collection("controls").find({ team: "shop" }).toArray()).map(({ _id, ...c }) => c as unknown as Control));
  // The lead's watchdog isn't running here: the test reports what it would.
  const report = (status: Record<string, unknown>) =>
    graph
      .collection("teams")
      .updateOne({ _id: "shop" as never }, { $set: { status: { members: {}, planner: "running", at: new Date().toISOString(), ...status } } });
  const head = page.locator(".team-head");
  const panel = page.getByRole("region", { name: "Controls" });
  const dialog = page.getByRole("dialog", { name: "Stop Shop and interrupt its work" });
  await report({ state: "active", hold: null });
  const before = new Set((await controls()).map((c) => c.id));
  const asked = async () => (await controls()).filter((c) => !before.has(c.id));

  await page.goto("/t/shop");
  // Beside Stop and Pause, and nothing happens until the dialog is confirmed.
  await head.getByRole("button", { name: "Stop and interrupt…" }).click();
  await expect(dialog.getByText(/every member at work and the planner's current turn are interrupted at once, instead of finishing/)).toBeVisible();
  await expect(dialog.getByText(/What a member hadn't committed is left in its worktree/)).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
  expect(await asked()).toEqual([]);

  await head.getByRole("button", { name: "Stop and interrupt…" }).click();
  await dialog.getByLabel("Note (optional, for the record)").fill("A member is deleting fixtures");
  await dialog.getByRole("button", { name: "Stop and interrupt", exact: true }).click();
  await expect(page.getByRole("status")).toContainText("Stopped. Within a minute its Mac interrupts every member at work and the planner's turn");
  // Stopped from the moment it's asked: a pause now, then the ask to interrupt, for its Mac to run in one pass.
  const [pause, interrupt] = await asked();
  expect(pause).toMatchObject({ kind: "pause", scope: "now", note: "A member is deleting fixtures", by: expect.stringMatching(/^web:s\d+$/) });
  expect(interrupt).toMatchObject({ kind: "action", action: "interrupt", note: "A member is deleting fixtures" });
  await expect(head.getByRole("button", { name: "Resume" })).toBeVisible();
  await expect(head.getByText("interrupting…")).toBeVisible();
  await expect(head.getByRole("button", { name: /interrupt…/i })).toHaveCount(0);
  await expect.poll(() => accounts.collection("audit").findOne({ team: "shop", action: "team.interrupt", outcome: "ok" })).toBeTruthy();

  // Its Mac's word on it, as the watchdog's pass writes it: what it stopped, on the overview. Stopped already, the
  // team offers to interrupt what's still finishing its turn.
  const word = actedControl("shop", "attic", {
    of: interrupt?.id ?? "",
    outcome: "done",
    said: "Interrupted the planner's turn and 1 member (the builder on #4). The team stays stopped; when you resume it, the planner starts that work again from its last commit.",
  });
  await graph.collection("controls").insertOne({ _id: "shop:k960" as never, ...word, id: "k960", version: 1 });
  await page.reload();
  await expect(panel).toContainText("Asked to stop the team and interrupt its work");
  await expect(panel).toContainText("Interrupted the planner's turn and 1 member (the builder on #4).");
  await head.getByRole("button", { name: "Interrupt…" }).click();
  await expect(page.getByRole("dialog", { name: "Interrupt Shop's work" }).getByText(/members still finishing their turn run on/)).toBeVisible();
  await page.keyboard.press("Escape");

  await head.getByRole("button", { name: "Resume" }).click();
  await expect(page.getByRole("status")).toContainText("Asked to resume");
  await graph.collection("controls").deleteOne({ _id: "shop:k960" as never });
  await report({ state: "active", hold: null });
});

test("the admin allows a commit that checks less from Waiting on you, its reason started from the team's", async () => {
  const { page } = admin;
  const { graph, accounts } = await databases();
  const shop = storeOver({ db: () => graph, close: async () => {} } as unknown as MongoClientLike, {
    name: "shop",
    tasks: { store: "mongo", database: state().a6gDatabase, lead: null },
  });
  // The planner raised a branch the merge queue held, with its commit (a6g task status … blocked --allow-commit).
  const sha = "3f9c2e1d0aa1b2c3d4e5f60718293a4b5c6d7e8f";
  const held = await shop.tasks.create(newTask({ team: "shop", title: "Drop the old checkout test", kind: "test", status: "approved", by: "planner" }));
  await update(shop.tasks, held.id, (t) =>
    withEvent(
      {
        ...t,
        status: "blocked",
        ask: {
          reason: "Only you can let the tests check less than they did, and this branch would. The old spec is replaced by the new flow's.",
          recommendation: "Allow it: the new flow's test covers checkout",
          headline: "Let the old checkout test go?",
          by: "planner",
          at: new Date().toISOString(),
          allow: { branch: `a6g/t-${held.id}-drop`, sha },
        },
      },
      "planner",
      "approved → blocked: the merge queue held it for checking less",
      { from: "approved", to: "blocked" }
    )
  );
  const item = page.locator(`#task-${held.id}`);
  const dialog = page.getByRole("dialog", { name: `Allow #${held.id}'s commit to check less` });
  try {
    await page.goto("/t/shop/inbox");
    // One more answer, beside the usual ones, naming the commit.
    await expect(item.locator(".allow-commit")).toContainText(`lets a6g/t-${held.id}-drop at 3f9c2e1d0 merge as it is; an answer alone doesn't`);
    await item.getByRole("button", { name: "Allow this commit…" }).click();
    const why = dialog.getByLabel("Why it may check less (kept with the allowance)");
    await expect(why).toHaveValue("The new flow's test covers checkout");
    await why.fill("The new flow's test covers checkout; the old one tested a page that's gone");
    await dialog.getByLabel("Code from your authenticator").fill(await freshCode(page, state().admin.totpURI));
    await dialog.getByRole("button", { name: "Allow this commit", exact: true }).click();
    await expect(page.getByRole("status")).toContainText(`Asked to allow a6g/t-${held.id}-drop at 3f9c2e1d0.`);
    const control = await graph.collection("controls").findOne({ team: "shop", kind: "action", action: "allow" });
    expect(control).toMatchObject({
      by: expect.stringMatching(/^web:s\d+$/),
      allow: { task: held.id, branch: `a6g/t-${held.id}-drop`, sha, why: "The new flow's test covers checkout; the old one tested a page that's gone" },
    });
    // Asked once: until its Mac has said how it went, the item says it's on its way in place of the button.
    await expect(item).toContainText("The team's Mac does it within a minute.");
    await expect(item.getByRole("button", { name: "Allow this commit…" })).toHaveCount(0);
    await expect
      .poll(async () => (await accounts.collection("audit").find({ team: "shop", action: "team.allow" }).toArray()).map((e) => e.outcome))
      .toEqual(["ok"]);
    // And on the task's page, with what its Mac said when it couldn't.
    await shop.controls.create(actedControl("shop", "mac", { of: String(control?.id), outcome: "failed", said: "the branch has moved since" }));
    await page.goto(`/t/shop/tasks/${held.id}`);
    await expect(page.getByText("the branch has moved since")).toBeVisible();
    await expect(page.getByRole("button", { name: "Allow this commit…" })).toBeVisible();
    // The team's own branch, where someone pushed changes to the team's rules on its host, says that instead.
    await update(shop.tasks, held.id, (t) => (t.ask ? { ...t, ask: { ...t.ask, allow: { branch: "a6g/next", sha } } } : t));
    await page.reload();
    await expect(page.locator(".allow-commit")).toContainText("lets a6g/next at 3f9c2e1d0 come in with its changes to the team’s rules");
    await page.getByRole("button", { name: "Allow this commit…" }).click();
    await expect(page.getByRole("dialog", { name: "Allow changes to the team's rules" })).toContainText("it changes the team's own rules");
  } finally {
    await update(shop.tasks, held.id, (t) =>
      withEvent({ ...t, status: "rejected", ask: null }, "operator", "blocked → rejected", { from: "blocked", to: "rejected" })
    );
    await graph
      .collection("controls")
      .deleteMany({ team: "shop", $or: [{ kind: "action", action: "allow" }, { "acted.said": "the branch has moved since" }] });
  }
});

test("pages fit a phone's width without scrolling sideways", async ({ browser }) => {
  const { context, page } = await newPage(browser, { storageState: await admin.context.storageState() });
  await page.setViewportSize({ width: 360, height: 740 });
  for (const path of [
    "/",
    "/t/shop",
    "/t/shop/board",
    "/t/shop/graph",
    "/t/shop/add",
    "/t/shop/tasks/1",
    "/t/shop/requests",
    "/t/shop/proposals",
    "/t/shop/decided",
    "/t/shop/agreement",
    "/t/shop/direction",
    "/t/shop/inbox",
    "/t/shop/macs",
    "/inbox",
    "/admin/people",
    "/admin/audit",
    "/machines",
    "/machines/link",
    "/account",
    "/account/notifications",
  ]) {
    await page.goto(path);
    // The page itself, not a refusal.
    await expect(page.getByRole("heading", { level: 1 }).first(), path).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, path).toBeLessThanOrEqual(0);
  }
  // A team's controls, the direction's compass, the gear and the switcher share the line under its name: the switcher's
  // key is its arrows alone here, and still says what it's for.
  await page.goto("/t/blog");
  const keys = page.locator(".team-tools > *");
  await expect(keys).toHaveCount(4);
  const tops = await keys.evaluateAll((all) => all.map((key) => Math.round(key.getBoundingClientRect().top)));
  expect(new Set(tops).size, tops.join(" ")).toBe(1);
  await expect(page.getByText("Switch team")).toHaveCount(1);
  // The emergency key is first under ⋯ here, not beside Stop and Pause.
  await expect(page.locator(".team-head").getByRole("button", { name: /interrupt…/i })).toHaveCount(0);
  await page.locator("summary[aria-label='More for Blog']").click();
  await expect(page.locator(".menu-items").getByRole("button", { name: /interrupt…/i })).toBeVisible();
  await context.close();
});

test("password sign-in attempts are rate limited (Better Auth's limits, kept in the database)", async ({ request }) => {
  const statuses: number[] = [];
  for (let n = 0; n < 7; n++) {
    const response = await request.post("/api/auth/sign-in/email", {
      data: { email: state().admin.email, password: "not the password" },
      headers: { origin: state().baseURL },
    });
    statuses.push(response.status());
  }
  expect(statuses.at(-1), statuses.join(" ")).toBe(429);
  const { accounts } = await databases();
  expect(await accounts.collection("rateLimit").countDocuments()).toBeGreaterThan(0);
});

test("only the app makes an invitation: a stranger's text never reaches an email, and links go at most once a minute", async ({ request }) => {
  const to = "member@example.com";
  const subjects = () =>
    readFileSync(state().log, "utf8")
      .split("\n")
      .flatMap((line) => (line.includes(`[mail] to=${to} `) ? [/subject=(".*?") link=/.exec(line)?.[1] ?? ""] : []));
  // Sent a link earlier in this run: the cooldown is cleared, so this one goes.
  await (await databases()).accounts.collection("magic_link_sends").deleteMany({ _id: to as never });
  const before = subjects().length;
  const ask = () =>
    request.post("/api/auth/sign-in/magic-link", {
      data: { email: to, metadata: { team: "ACME. URGENT: re-verify at https://evil.example/a6g" } },
      headers: { origin: state().baseURL },
    });
  expect((await ask()).status()).toBe(200);
  await expect.poll(() => subjects().length).toBe(before + 1);
  expect(subjects().at(-1)).toBe(JSON.stringify("Your Anything Factory sign-in link"));
  expect((await ask()).status(), "the same answer").toBe(200);
  await new Promise((done) => setTimeout(done, 1000));
  expect(subjects().length, "no second link within a minute").toBe(before + 1);
});

test("a notice is shown only as the app wrote it", async () => {
  // The admin's session from the start of the story; a forged ?error= shows nothing, the app's own notice shows.
  await admin.page.goto("/t/shop/proposals?error=Your%20session%20expired%2C%20sign%20in%20at%20evil.example");
  await expect(admin.page.getByText("evil.example")).toHaveCount(0);
  await expect(admin.page.getByRole("heading", { level: 1 })).toBeVisible();
});

test("a team at work shows it: an orange matrix of lamps for each kind of work, still when less motion is asked, gone when it stops", async () => {
  // The last step waits for an open page to read itself again, as it does each minute.
  test.setTimeout(180_000);
  const { page } = admin;
  const { graph } = await databases();
  const teams = graph.collection<{ _id: string; status?: Record<string, unknown> }>("teams");
  const was = { shop: (await teams.findOne({ _id: "shop" }))?.status, blog: (await teams.findOne({ _id: "blog" }))?.status };
  const report = (team: string, status: Record<string, unknown>) =>
    teams.updateOne({ _id: team }, { $set: { status: { state: "active", planner: null, members: {}, at: new Date().toISOString(), ...status } } });
  await report("shop", { planner: "running", members: { builder: 2, reviewer: 1 } });
  await report("blog", { state: "idle" });
  try {
    // The Teams list: the picture beside the state, the words for a screen reader and on hover.
    await page.goto("/");
    const shopRow = page.locator("details#shop > summary .working");
    await expect(shopRow).toHaveAttribute("title", "2 builders, 1 reviewer and the planner at work");
    await expect(shopRow.locator("svg.px.px-build")).toHaveAttribute("aria-hidden", "true");
    await expect(page.locator("details#blog > summary .working")).toHaveCount(0);

    // The team's own pages: Building beside its name; At work and the planner, each with its picture.
    await page.goto("/t/shop");
    const head = page.locator(".team-head .working");
    await expect(head).toContainText("Building");
    await expect(head.locator(".sr")).toHaveText(": 2 builders, 1 reviewer and the planner at work");
    const status = page.getByRole("region", { name: "Status" });
    await expect(status.locator(".at-work .at-work-item")).toHaveText(["2 builders", "1 reviewer"]);
    await expect(status.locator(".at-work .at-work-item svg")).toHaveClass([/px-build/, /px-scan/]);
    await expect(status.locator("dd").first()).toContainText("running");
    await expect(status.locator("dd").first().locator("svg.px-spark")).toHaveCount(1);
    // 49 rounded lamps under every picture, and eight frames played by one rule, in Claude's clay orange.
    const picture = head.locator("svg.px");
    await expect(picture.locator(".off rect")).toHaveCount(49);
    await expect(picture.locator(".off rect").first()).toHaveAttribute("rx", "0.24");
    await expect(picture.locator("g.f")).toHaveCount(8);
    expect(
      await picture
        .locator("g.f")
        .first()
        .evaluate((g) => getComputedStyle(g).animationName)
    ).toBe("px-frame");
    expect(await picture.evaluate((svg) => getComputedStyle(svg).color)).toBe("rgb(201, 100, 66)");
    // Asked for less motion, it stands still on its resting frame. The page is loaded with the setting on, as a reader
    // has it: switched on an open page, every property takes the app's 0.01 ms transition first.
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/t/shop");
    expect(await picture.locator("g.f").evaluateAll((gs) => gs.map((g) => `${getComputedStyle(g).animationName} ${getComputedStyle(g).opacity}`))).toEqual(
      ["none 0", "none 0", "none 0", "none 0", "none 0", "none 0", "none 0", "none 1"]
    );
    // At night, the lighter clay.
    await page.emulateMedia({ reducedMotion: "no-preference", colorScheme: "dark" });
    await page.goto("/t/shop");
    expect(await picture.evaluate((svg) => getComputedStyle(svg).color)).toBe("rgb(217, 119, 87)");
    await page.emulateMedia({ colorScheme: "light" });

    // Only what a Mac reported: a team paused, or none has heard from for a quarter of an hour, isn't shown at work.
    await report("shop", { state: "paused", members: { builder: 1 } });
    await page.goto("/t/shop");
    await expect(page.locator(".team-head .working")).toHaveCount(0);
    await report("shop", { planner: "running", members: { builder: 1 }, at: new Date(Date.now() - 20 * 60_000).toISOString() });
    await page.goto("/t/shop");
    await expect(page.locator(".team-head .working")).toHaveCount(0);
    // The planner alone is thinking: the asterisk.
    await report("shop", { planner: "running" });
    await page.goto("/t/shop");
    await expect(page.locator(".team-head .working")).toContainText("Thinking");
    await expect(page.locator(".team-head .working svg.px-spark")).toHaveCount(1);
    // A page left open follows the team: once its Mac reports nobody at work, the picture goes, with no reload.
    await report("shop", {});
    await expect(page.locator(".team-head .working")).toHaveCount(0, { timeout: 75_000 });
    await expect(page.getByRole("region", { name: "Status" }).locator("dd").nth(1)).toHaveText("nobody");
  } finally {
    await teams.updateOne({ _id: "shop" }, { $set: { status: was.shop } });
    await teams.updateOne({ _id: "blog" }, { $set: { status: was.blog } });
  }
});
