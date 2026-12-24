// Organisations as the people in them use them: the admin sets one up, puts a team and people in it, defines a role and
// says who holds a right; someone with that role sees what it allows; and what takes two people waits for the second.
import { expect, type Page, test } from "@playwright/test";
import { nowIso } from "../../../lib/tasks/model.ts";
import { dayOf } from "../../../lib/tasks/spend.ts";
import { checkExport } from "../../../lib/tasks/trail.ts";
import { closeMongo } from "../../server/db.ts";
import { storeFor } from "../../server/factory.ts";
import { changeOrganisation } from "../../server/organisations.ts";
import {
  closeDatabases,
  databases,
  type Enrolled,
  enrolled,
  freshCode,
  keepWorld,
  nextLink,
  newPage,
  mailsTo,
  readsOnAPhone,
  signInAs,
  signInAsAdmin,
  state,
} from "./helpers.ts";

// An authenticator's code is taken once, and there's a new one each half minute: a test that gives four waits for three.
test.describe.configure({ mode: "serial", timeout: 180_000 });

const ANN = "ann@acme.example";
const BOB = "bob@acme.example";
const EVE = "eve@acme.example";
// Each from an address of their own: tries at signing in are counted by address.
const IP = { ann: "203.0.113.61", bob: "203.0.113.62", eve: "203.0.113.63" };
let putBack: () => Promise<void>;
let operator: Page;
let ann: Page;
let bob: Page;
let people: Record<"ann" | "bob", Enrolled>;
// Two proposals of these tests' own: by now the others may have decided the ones they share.
const PROPOSED = { approve: "9311", refuse: "9312" };

test.beforeAll(async ({ browser }) => {
  putBack = await keepWorld([ANN, BOB, EVE]);
  people = { ann: await enrolled(ANN, "Ann Acme", IP.ann), bob: await enrolled(BOB, "Bob Acme", IP.bob) };
  await closeMongo();
  const { graph } = await databases();
  const like = await graph.collection("tasks").findOne({ _id: `shop:${state().proposals.untouched}` as never });
  for (const id of Object.values(PROPOSED))
    await graph.collection("tasks").insertOne({ ...like, _id: `shop:${id}` as never, id, title: `Proposal ${id}` });
  ({ page: operator } = await newPage(browser));
  await signInAsAdmin(operator);
  ({ page: ann } = await newPage(browser, { ip: IP.ann }));
  ({ page: bob } = await newPage(browser, { ip: IP.bob }));
});
test.afterAll(async () => {
  await putBack();
  await closeMongo();
  await closeDatabases();
});

const said = (page: Page, words: string | RegExp) => expect(page.getByRole("status").filter({ hasText: words }).first()).toBeVisible();
const operatorCode = () => freshCode(operator, state().admin.totpURI);
const organisationOf = async (id: string) => (await databases()).graph.collection("organisations").findOne({ _id: id as never });

test("with none set up, nothing on the site speaks of organisations; the admin sets one up and puts a team in it", async () => {
  const nav = operator.getByRole("navigation").first();
  await expect(nav.getByRole("link", { name: /Organisation|Approvals/ })).toHaveCount(0);
  await operator.goto("/organisation");
  await operator.getByLabel("Name", { exact: true }).fill("Acme");
  await operator.getByLabel("Short name").fill("acme");
  await operator.getByRole("button", { name: "Set it up" }).click();
  await said(operator, "Acme is set up");
  await expect(nav.getByRole("link", { name: "Organisations" })).toBeVisible();
  // One more link in the bar, and it's still one row.
  expect((await operator.getByRole("banner").boundingBox())?.height).toBeLessThan(70);
  await operator.getByRole("link", { name: "Acme", exact: true }).click();
  await operator.getByLabel("Put a team in").selectOption("shop");
  // Whoever has a role on it and isn't in Acme is named first, and has none after.
  await expect(operator.getByRole("region", { name: "Teams" })).toContainText(new RegExp(`With Shop, .*${state().member}.* the role they have on it`));
  await operator.getByRole("button", { name: "Put it in" }).click();
  await said(operator, "shop is in now");
  await expect(operator.getByRole("region", { name: "Teams" })).toContainText("Shop");
  const { accounts } = await databases();
  const member = await accounts.collection("user").findOne({ email: state().member });
  expect(await accounts.collection("memberships").countDocuments({ userId: String(member?._id), team: "shop" })).toBe(0);
});

test("people are added by email, with a role on every team, and put in a group", async () => {
  await operator.goto("/organisation/acme");
  for (const [email, name, role] of [
    [ANN, "Ann Acme", "admin"],
    [BOB, "Bob Acme", "contributor"],
  ] as const) {
    await operator.getByText("Add someone", { exact: true }).click();
    const form = operator.locator("form").filter({ has: operator.getByRole("button", { name: "Add and email a link" }) });
    await form.getByLabel("Email").fill(email);
    await form.getByLabel("Name").fill(name);
    await form.getByLabel("Role on all its teams").selectOption(role);
    // A role that may do more than a member's takes a code, and the form asks for one only then.
    const code = form.getByLabel("Code from your authenticator");
    if (role === "admin") {
      await form.getByRole("button", { name: "Add and email a link" }).click();
      await expect(operator.getByRole("alert").first()).toBeVisible();
      expect((await organisationOf("acme"))?.["people"] ?? {}, "nobody without it").toEqual({});
      await form.getByLabel("Email").fill(email);
      await form.getByLabel("Name").fill(name);
      await form.getByLabel("Role on all its teams").selectOption(role);
      await code.fill(await operatorCode());
    } else await expect(code).toBeHidden();
    await form.getByRole("button", { name: "Add and email a link" }).click();
    await said(operator, `${email} is in Acme now`);
  }
  await operator.getByText("Make a group", { exact: true }).click();
  const group = operator.locator("form").filter({ has: operator.getByRole("button", { name: "Make the group" }) });
  await group.getByLabel("Short name").fill("release");
  await group.getByLabel("Name", { exact: true }).fill("Release managers");
  await group.getByRole("button", { name: "Make the group" }).click();
  await said(operator, "Release managers is made");
  for (const email of [ANN, BOB]) {
    await operator.getByLabel("Put someone in Release managers").selectOption({ label: await optionWith(operator, email) });
    await operator.getByRole("button", { name: "Put in" }).click();
    await said(operator, `${email} is in Release managers`);
  }
});
const optionWith = async (page: Page, words: string): Promise<string> =>
  ((await page.locator("option").filter({ hasText: words }).first().textContent()) ?? "").trim();

test("a role the organisation defines allows what it says, on its teams, and nothing else", async ({ browser }) => {
  await operator.goto("/organisation/acme/access");
  await operator.getByText("Make a role", { exact: true }).click();
  const form = operator.locator("form").filter({ has: operator.getByRole("button", { name: "Make the role" }) });
  await form.getByLabel("Short name").fill("auditor");
  await form.getByLabel("Name", { exact: true }).fill("Auditor");
  await form.getByLabel("Read the decision log").check();
  await form.getByLabel("Code from your authenticator").fill("000000");
  await form.getByRole("button", { name: "Make the role" }).click();
  await expect(operator.getByRole("alert").filter({ hasText: "That code isn't right" })).toBeVisible();
  await form.getByLabel("Code from your authenticator").fill(await operatorCode());
  await form.getByRole("button", { name: "Make the role" }).click();
  await said(operator, "Auditor is made");
  await operator.goto("/organisation/acme");
  await operator.getByText("Add someone", { exact: true }).click();
  const add = operator.locator("form").filter({ has: operator.getByRole("button", { name: "Add and email a link" }) });
  await add.getByLabel("Email").fill(EVE);
  await add.getByLabel("Name").fill("Eve Acme");
  await add.getByLabel("Role on all its teams").selectOption("auditor");
  const seen = mailsTo(EVE).length;
  await add.getByRole("button", { name: "Add and email a link" }).click();
  await said(operator, `${EVE} is in Acme now`);
  const { context, page: eve } = await newPage(browser, { ip: IP.eve });
  await eve.goto(await nextLink(EVE, seen));
  await expect(eve.getByRole("heading", { name: "Teams", exact: true })).toBeVisible();
  await expect(eve.getByRole("link", { name: "Shop: overview" })).toBeVisible();
  expect((await eve.context().request.get("/t/shop/decided")).status()).toBe(200);
  for (const path of ["/t/shop/board", "/t/shop/inbox", "/t/shop/settings", "/t/blog", "/organisation", "/organisation/acme", "/admin/people"])
    expect((await eve.context().request.get(path)).status(), path).toBe(404);
  await context.close();
});

test("the admin says who holds a right, and that approving takes two; then it's theirs alone", async () => {
  await operator.goto("/organisation/acme/access");
  const part = operator.getByRole("region", { name: "Approve proposals" });
  // By the keyboard alone: open it, tick the group and the two, give the code, save.
  const group = part.getByLabel("Release managers");
  await expect(async () => {
    await part.locator("summary").focus();
    await operator.keyboard.press("Enter");
    await expect(group).toBeVisible({ timeout: 1000 });
  }).toPass();
  await group.focus();
  await operator.keyboard.press("Space");
  await expect(group).toBeChecked();
  await part.getByLabel("It takes two different people").focus();
  await operator.keyboard.press("Space");
  await part.getByLabel("Code from your authenticator").focus();
  await operator.keyboard.type(await operatorCode());
  await operator.keyboard.press("Enter");
  await said(operator, "Approve proposals: saved");
  await expect(part).toContainText("Release managers, two different people");
  // The operator isn't one of them: there's nothing for them to decide.
  expect((await operator.context().request.get("/t/shop/proposals")).status()).toBe(404);
});

test("one of them approves, it waits for the other, and goes ahead with both on it", async () => {
  await signInAs(ann, people.ann);
  await signInAs(bob, people.bob);
  const id = PROPOSED.approve;
  await ann.goto("/t/shop/proposals");
  await ann.getByRole("button", { name: `Approve #${id}`, exact: true }).click();
  await said(ann, /Acme asks for two people, so it goes ahead once someone else from Release managers agrees/);
  expect((await storeFor("shop").tasks.get(id))?.status, "nothing happened yet").toBe("proposed");
  // Their own ask isn't theirs to agree to.
  await ann.goto("/approvals");
  const own = ann.getByRole("region", { name: new RegExp(`Approve #${id}`) });
  await expect(own).toContainText("asked by you");
  await expect(own.getByRole("button", { name: /^Agree/ })).toHaveCount(0);
  // Bob, a contributor who holds the right by his group, sees it counted in the header.
  await bob.goto("/");
  await bob.getByRole("navigation").first().getByRole("link", { name: "Approvals 1" }).click();
  const theirs = bob.getByRole("region", { name: new RegExp(`Approve #${id}`) });
  await expect(theirs).toContainText("asked by Ann Acme");
  await theirs.getByLabel("Code from your authenticator").fill("000000");
  await theirs.getByRole("button", { name: /^Agree/ }).click();
  await expect(bob.getByRole("alert").filter({ hasText: "That code isn't right" })).toBeVisible();
  await expect(theirs, "still waiting").toBeVisible();
  await theirs.getByLabel("Code from your authenticator").fill(await freshCode(bob, people.bob.totpURI));
  await theirs.getByRole("button", { name: /^Agree/ }).click();
  await said(bob, `#${id} approved`);
  await expect(bob.getByText("Nothing waits for a second person's yes.")).toBeVisible();
  const task = await storeFor("shop").tasks.get(id);
  expect(task?.status).toBe("approved");
  expect(task?.approval?.people?.map((p) => p.person)).toEqual([people.ann.id, people.bob.id]);
  // Names stay in the accounts: the graph has ids alone.
  expect(JSON.stringify(task?.approval)).not.toContain("acme.example");
  const { accounts } = await databases();
  const [waiting] = await accounts.collection("approvals").find({}).toArray();
  expect([waiting?.["state"], waiting?.["fields"]]).toEqual(["given", null]);
});

test("the second person may refuse, and rejecting takes one of them", async () => {
  const id = PROPOSED.refuse;
  await ann.goto("/t/shop/proposals");
  await ann.getByRole("button", { name: `Approve #${id}`, exact: true }).click();
  await said(ann, "Acme asks for two people");
  await bob.goto("/approvals");
  await bob.getByRole("button", { name: /^Refuse/ }).click();
  await said(bob, "Refused. It won't be done.");
  expect((await storeFor("shop").tasks.get(id))?.status).toBe("proposed");
});

test("a rule is locked with its reason; the team's settings show it, and its budget can't pass it", async () => {
  await operator.goto("/organisation/acme/rules");
  await expect(operator.getByRole("region", { name: "Locked", exact: true })).toContainText("Nothing: each team has its own rules");
  const open = async (title: string) => {
    const part = operator.locator("details").filter({ has: operator.getByText(title, { exact: true }) });
    await part.locator("summary").click();
    return part;
  };
  const spend = await open("What each team may spend");
  await spend.getByLabel("Dollars").fill("50");
  await spend.getByLabel(/^Why/).fill("the year's plan");
  await spend.getByLabel("Code from your authenticator").fill(await operatorCode());
  await spend.getByRole("button", { name: "Lock it" }).click();
  await said(operator, "Spend a day: locked");
  const handoffs = await open("Hand-offs code may take");
  await handoffs.getByLabel(/^Hand-off/).selectOption("merge");
  await handoffs.getByLabel("Never code's").selectOption("area");
  await handoffs.getByLabel(/^Which/).fill("payments, refunds");
  await handoffs.getByLabel(/^Why/).fill("a person checks money");
  await handoffs.getByLabel("Code from your authenticator").fill(await operatorCode());
  await handoffs.getByRole("button", { name: "Lock it" }).click();
  await said(operator, "Hand-off: Queue the merge: locked");
  await expect(operator.getByRole("region", { name: "Hand-off: Queue the merge" })).toContainText(
    "Never code's for area payments or refunds: the planner does those. Why: a person checks money"
  );

  // The team's own page says what holds, why, and that its Mac, which reads such rules, hasn't read this one yet.
  await storeFor("shop").report({ state: "active", planner: "running", members: { builder: 1 }, at: nowIso(), held: {} });
  await operator.goto("/t/shop/settings");
  const rules = operator.getByRole("region", { name: "Rules from Acme" });
  await expect(rules).toContainText("Spend a day: each team stops at $50 a day. Why: the year's plan");
  await expect(rules).toContainText("The team's Mac hasn't read this yet");
  const budget = operator.locator("#budget form");
  await budget.getByLabel("Dollars, API-equivalent").check();
  await budget.locator("[name=daily]").fill("80");
  await budget.locator("[name=weekly]").fill("");
  await budget.locator("[name=total]").fill("");
  await budget.getByLabel(/authenticator/).fill(await operatorCode());
  await budget.getByRole("button", { name: /budget/i }).click();
  await expect(operator.getByRole("alert").filter({ hasText: "Acme lets each team spend at most $50 a day (the year's plan)" })).toBeVisible();

  await operator.goto("/organisation/acme/rules");
  const locked = operator.getByRole("region", { name: "Spend a day" });
  await locked.locator("summary").click();
  await locked.getByLabel("Code from your authenticator").fill(await operatorCode());
  await locked.getByRole("button", { name: "Unlock: Spend a day" }).click();
  await said(operator, "Spend a day: unlocked");
  await expect(locked).toHaveCount(0);
});

test("its audit trail has what people did, checks out, finds what was changed, and is there to keep", async () => {
  const { graph, accounts } = await databases();
  await operator.goto("/organisation/acme/audit");
  const done = operator.getByRole("region", { name: "What was done" });
  await expect(done).toContainText("Organisation's locked rule changed");
  await expect(done).toContainText(state().admin.email);
  // A team's own, with what was asked of it on the site, by whom.
  await operator.getByLabel(/^Trail/).selectOption("shop");
  await operator.getByRole("button", { name: "Show" }).click();
  await expect(operator).toHaveURL(/of=shop/);
  await expect(done).toContainText(ANN);
  // Addresses are looked up: the trail has none.
  expect(JSON.stringify(await graph.collection("trail").find({}).toArray())).not.toMatch(/@[a-z]+\.example/);

  const check = operator.getByRole("button", { name: "Check it now" });
  await check.click();
  await said(operator, "none was changed, taken out, moved or cut off");
  const entry = await graph.collection("trail").findOne({ chain: "shop", seq: 1 });
  await graph.collection("trail").updateOne({ _id: entry?._id }, { $set: { does: "task.nothing" } });
  await check.click();
  await expect(operator.getByRole("alert").filter({ hasText: "Entry 1 was changed" })).toBeVisible();
  await graph.collection("trail").updateOne({ _id: entry?._id }, { $set: { does: entry?.does } });

  // The file it gives checks out by itself, and CSV opens in a spreadsheet.
  const jsonl = await operator.request.get("/organisation/acme/audit/export?of=shop&as=jsonl");
  expect(jsonl.headers()["content-disposition"]).toContain("shop-audit.jsonl");
  expect(checkExport(await jsonl.text()).problems).toEqual([]);
  const csv = await (await operator.request.get("/organisation/acme/audit/export?as=csv")).text();
  expect(csv.split("\n")[0]).toContain("seq");
  // Bob may do nothing here: neither the page nor the file is there for him.
  for (const path of ["/organisation/acme/audit", "/organisation/acme/audit/export"]) expect((await bob.request.get(path)).status()).toBe(404);

  await operator.goto("/organisation/acme/audit");
  await operator.getByText("Change how long", { exact: true }).click();
  await operator.getByLabel(/^Days/).fill("7");
  await operator.getByLabel("Code from your authenticator").fill(await operatorCode());
  await operator.getByRole("button", { name: "Keep it that long" }).click();
  await expect(operator.getByRole("alert").filter({ hasText: "kept from 30 to 3650 days" })).toBeVisible();
  await operator.getByLabel(/^Days/).fill("365");
  await operator.getByLabel("Code from your authenticator").fill(await operatorCode());
  await operator.getByRole("button", { name: "Keep it that long" }).click();
  await said(operator, "Kept 365 days");
  await expect(operator.getByRole("region", { name: "How long it's kept" })).toContainText("365 days: this trail and each team's");
  expect(await accounts.collection("trail_seen").countDocuments({})).toBeGreaterThan(1);
});

test("what a department spends, and the budget its teams share, which the team's own page says too", async () => {
  const { graph } = await databases();
  // Two teams in a group, on the clock of the machine this runs on, as a Mac's would be.
  await changeOrganisation("acme", (o) => {
    o.groups["design"] = { name: "Design", people: [], teams: ["shop"], role: null, budget: null };
  });
  const day = (ago: number) => dayOf(new Date(Date.now() - ago * 86_400_000));
  for (const [ago, cost] of [
    [0, 9],
    [20, 4],
  ] as const)
    await graph.collection("usage").updateOne(
      { _id: `shop:${day(ago)}:acme-test` as never },
      {
        $set: {
          ...{ team: "shop", day: day(ago), machine: "acme-test", updatedAt: new Date().toISOString() },
          rows: [{ role: "builder", model: "opus", task: null, requests: 1, input: 1, output: 1, cacheRead: 0, cacheWrite: 0, cost, unpriced: 0 }],
        },
      },
      { upsert: true }
    );
  await operator.goto("/organisation/acme");
  await operator.getByRole("link", { name: "Spend", exact: true }).click();
  await expect(operator).toHaveURL(/\/organisation\/acme\/spend$/);
  const design = operator.getByRole("region", { name: "Design" });
  const figure = async (label: string): Promise<number> =>
    Number(((await design.getByRole("listitem").filter({ hasText: label }).locator("b").textContent()) ?? "").replace(/[$,]/g, ""));
  expect(await figure("Today")).toBeGreaterThanOrEqual(9);
  expect(await figure("Last 30 days")).toBeGreaterThanOrEqual(13);
  await expect(design.getByRole("link", { name: "Shop" })).toHaveAttribute("href", "/t/shop/spend");

  // By keyboard: opened, a figure that isn't one refused, then the budget with a code.
  await design.getByText("Set a budget", { exact: true }).focus();
  await operator.keyboard.press("Enter");
  await design.getByLabel("Dollars a day").fill("10");
  await design.getByLabel("Code from your authenticator").fill("000000");
  await operator.keyboard.press("Enter");
  await expect(operator.getByRole("alert").first()).toBeVisible();
  await design.getByLabel("Code from your authenticator").fill(await operatorCode());
  await operator.keyboard.press("Enter");
  await said(operator, "Design's teams may spend $10 a day");
  const kept = await graph.collection("organisations").findOne({ _id: "acme" as never });
  expect(kept?.["groups"].design.budget).toEqual({ daily: 10, weekly: null, autoResume: true });
  await operator.goto("/organisation/acme/spend");
  await expect(design).toContainText("of $10");
  await expect(design).toContainText(/near the budget|over the budget/);
  await operator.goto("/t/shop/settings");
  await expect(operator.getByRole("region", { name: "Rules from Acme" })).toContainText(
    "What Design's teams spend together: $10 a day, then each of them pauses"
  );

  // Bob, a contributor, hasn't this page; Ann, its admin, takes the budget away.
  expect((await bob.request.get("/organisation/acme/spend")).status()).toBe(404);
  await ann.goto("/organisation/acme/spend");
  const hers = ann.getByRole("region", { name: "Design" });
  await hers.getByText("Change its budget", { exact: true }).click();
  await hers.getByLabel("Dollars a day").fill("");
  await hers.getByLabel("Code from your authenticator").fill(await freshCode(ann, people.ann.totpURI));
  await hers.getByRole("button", { name: "Save Design's budget" }).click();
  await said(ann, "Design has no budget now.");
});

test("the organisation's pages and approvals read on a phone, in light and dark", async () => {
  await ann.goto("/t/shop/proposals");
  await ann.getByRole("button", { name: `Approve #${state().proposals.untouched}`, exact: true }).click();
  await said(ann, "Acme asks for two people");
  await readsOnAPhone(bob, "/approvals");
  for (const path of [
    "/organisation",
    "/organisation/acme",
    "/organisation/acme/access",
    "/organisation/acme/rules",
    "/organisation/acme/spend",
    "/organisation/acme/audit",
    "/organisation/acme/data",
  ])
    await readsOnAPhone(operator, path);
});

test("a copy of a person, then they're erased; and the organisation is deleted, its teams kept", async () => {
  const { accounts, graph } = await databases();
  const person = await accounts.collection("user").findOne({ email: BOB });
  await operator.goto("/organisation/acme/data");
  const people = operator.getByRole("region", { name: "A person" });
  const row = people.getByRole("listitem").filter({ hasText: BOB });
  const copy = await (await operator.request.get((await row.getByRole("link").getAttribute("href")) ?? "")).json();
  expect(copy.account.email).toBe(BOB);
  expect(await (await operator.request.get("/organisation/acme/data/export")).text()).toContain('"collection":"tasks"');

  // By keyboard: opened, a code typed, and sent.
  await row.getByText(`Erase ${BOB}`).focus();
  await operator.keyboard.press("Enter");
  await row.getByLabel("Code from your authenticator").fill("000000");
  await operator.keyboard.press("Enter");
  await expect(operator.getByRole("alert").first()).toBeVisible();
  expect(await accounts.collection("user").countDocuments({ email: BOB })).toBe(1);
  // Approving proposals takes two people here, and he's one of the two: someone else holds it first.
  await row.getByLabel("Code from your authenticator").fill(await operatorCode());
  await operator.keyboard.press("Enter");
  await expect(operator.getByRole("alert").filter({ hasText: "takes two people, and fewer than two hold it" })).toBeVisible();
  expect(await accounts.collection("user").countDocuments({ email: BOB })).toBe(1);
  await changeOrganisation("acme", (o) => void (o.rights = {}));
  await row.getByLabel("Code from your authenticator").fill(await operatorCode());
  await operator.keyboard.press("Enter");
  await said(operator, "They're erased.");
  await expect(row).toHaveCount(0);
  expect(await accounts.collection("user").countDocuments({ email: BOB })).toBe(0);
  // They're out at once, and the trail names them no more and still checks out.
  await bob.goto("/");
  await expect(bob).toHaveURL(/sign-in/);
  await operator.goto("/organisation/acme/audit");
  await expect(operator.getByRole("region", { name: "What was done" })).toContainText("Someone since erased");
  await expect(operator.getByRole("region", { name: "What was done" })).not.toContainText(BOB);
  expect(JSON.stringify(await graph.collection("trail").find({}).toArray())).toContain(String(person?._id));
  await operator.getByRole("button", { name: "Check it now" }).click();
  await said(operator, "none was changed, taken out, moved or cut off");

  const tasks = await graph.collection("tasks").countDocuments({ team: "shop" });
  await operator.goto("/organisation/acme/data");
  const gone = operator.getByRole("region", { name: "Delete Acme" });
  await gone.getByText("Delete it", { exact: true }).click();
  await gone.getByLabel(/^Its short name/).fill("acme");
  await gone.getByLabel("Code from your authenticator").fill(await operatorCode());
  await gone.getByRole("button", { name: "Delete Acme" }).click();
  await said(operator, "Acme is deleted. Its teams are in no organisation.");
  await expect(operator).toHaveURL(/\/organisation(\?|$)/);
  // What stays of it is a note, for the teams' Macs, that it's gone.
  expect(Object.keys((await organisationOf("acme")) ?? {}).sort()).toEqual(["_id", "gone", "proof", "version"]);
  expect(await graph.collection("tasks").countDocuments({ team: "shop" })).toBe(tasks);
  await operator.goto("/t/shop");
  await expect(operator.getByRole("heading").first()).toBeVisible();
});
