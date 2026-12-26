// The Macs a team runs on, from its Overview: the operator puts another of their Macs on it, watches it join, limits what
// it spends and chooses what it runs on, takes back what they asked, and takes it off again, also once it's gone for good; by
// keyboard, and on a phone. What the Macs would say is
// written here as they write it (lib/macs.ts), since no Mac runs in these tests.
import { type BrowserContext, expect, type Page, test } from "@playwright/test";
import { macSaidControl } from "../../../lib/tasks/controls.ts";
import type { MacProgress } from "../../../lib/tasks/mac.ts";
import { type MongoClientLike, storeOver } from "../../../lib/tasks/mongo.ts";
import type { Store } from "../../../lib/tasks/store.ts";
import { closeDatabases, databases, freshCode, keepWorld, newPage, signInAsAdmin, signInByLink, state } from "./helpers.ts";

test.describe.configure({ mode: "serial" });
let admin: { context: BrowserContext; page: Page };
let putBack: () => Promise<void>;
let store: Store;
const ID = (n: number): string => `m${String(n).repeat(24)}`;
const RULES = { lead: "workshop", named: false, may: [] as string[], pushes: true };

test.beforeAll(async ({ browser }) => {
  putBack = await keepWorld([]);
  const { graph, accounts } = await databases();
  store = storeOver({ db: () => graph, close: async () => {} } as unknown as MongoClientLike, {
    name: "shop",
    tasks: { store: "mongo", database: state().a6gDatabase, lead: null },
  });
  const attic = await accounts.collection("machines").findOne({ name: "attic" });
  if (!attic) throw new Error("no attic");
  const now = new Date();
  const projects = { dir: "~/code", repos: [], subscriptions: [{ name: "work", percent: 41 }, { name: "spare", percent: 5 }], github: "octocat", reads: ["stop", "roles", "mac"] }; // prettier-ignore
  // Shop's lead, one that can build for it too, and one that hasn't been told that it may.
  const mac = (n: number, name: string, more: object = {}) => ({
    ...attic,
    ...{ _id: ID(n), uid: `uid-${name}`, name, tokenHash: `macs-${name}`, teams: [], factory: "0.10.0", at: now, lastSeenAt: now },
    ...{ projects, projectsKnown: true, health: null },
    ...more,
  });
  await accounts.collection("machines").deleteMany({});
  await accounts.collection("machines").insertMany([mac(1, "workshop"), mac(2, "annex"), mac(3, "loft", { projects: null })] as never[]);
  await graph.collection<{ _id: string }>("teams").updateOne(
    { _id: "shop" },
    {
      $set: {
        ...{ branch: "a6g/next", repo: { name: "octocat/shop", url: "https://github.com/octocat/shop" } },
        "status.machines": RULES,
      },
    }
  );
  await graph.collection("controls").deleteMany({ team: "shop" });
  await onTheTeam("workshop", "lead");
  admin = await newPage(browser);
  await signInAsAdmin(admin.page);
});
test.afterAll(async () => {
  await admin.context.close();
  await putBack();
  await closeDatabases();
});

const onTheTeam = (name: string, part: "lead" | "worker", at = new Date()) => {
  const now = at.toISOString();
  const available = ["work", "spare"].map((sub) => ({ name: sub, percent: 5, resetsAt: null, closed: null }));
  const subscriptions = { available, use: {}, roles: { builder: null }, moving: {}, waiting: {} };
  return store.machines?.put({ team: "shop", machine: `uid-${name}`, name, formerly: [], part, since: now, seen: now, factory: "0.10.0", subscriptions }); // prettier-ignore
};
const lastAsk = async (kind = "mac") =>
  (await store.controls.all()).filter((control) => control.kind === kind).at(-1) ?? expect(null, kind).not.toBeNull();
const says = async (progress: Partial<MacProgress>): Promise<void> => {
  const { id = "" } = (await lastAsk()) || {};
  await store.controls.create(macSaidControl("shop", "annex", { of: id, step: "picked-up", problem: null, ...progress }));
  // The page looks again as soon as it's looked at.
  await admin.page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
};
const macs = () => admin.page.getByRole("region", { name: "Macs" });
const line = (name: string) =>
  macs()
    .getByRole("listitem")
    .filter({ has: admin.page.getByRole("heading", { name, exact: true }) });
const code = () => freshCode(admin.page, state().admin.totpURI);
const fits = async (what: string): Promise<void> => {
  const over = await admin.page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(over, what).toBeLessThanOrEqual(0);
};

test("the operator puts another Mac on a team, told what that changes, and watches it join", async () => {
  const { page } = admin;
  await page.goto("/t/shop");
  await expect(macs()).toContainText("workshop runs the team by itself");
  await macs().getByRole("link", { name: "Put another Mac on it" }).click();
  await expect(page.getByRole("heading", { name: "Put another Mac on Shop" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Overview", exact: true })).toHaveAttribute("aria-current", "page");
  // Those that can and those that can't, and never the one that's on it already.
  await expect(page.getByRole("radio", { name: /^annex/ })).toBeChecked();
  await expect(page.getByRole("radio", { name: /^loft/ })).toBeDisabled();
  await expect(page.locator(".mac-off").filter({ hasText: "loft" })).toContainText("it hasn't been told that it may");
  await expect(page.getByRole("radio", { name: /^workshop/ })).toHaveCount(0);
  await expect(page.getByText("From then on the team pushes its work to octocat/shop")).toBeVisible();
  await page.getByRole("button", { name: "Add spare to the list" }).click();

  // The code is typed and sent by keyboard alone.
  await page
    .getByRole("region", { name: "Put another Mac on Shop" })
    .getByLabel("Code from your authenticator")
    .fill(await code());
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/t\/shop(#macs)?$/);
  await expect(page.locator(".toast")).toContainText("Asked annex to build for the team");
  expect(await lastAsk()).toMatchObject({
    by: expect.stringMatching(/^web:s\d+$/),
    mac: { do: "join", machine: ID(2), name: "annex", repo: "octocat/shop", branch: "a6g/next", use: ["spare"] },
  });

  // Its line is there from then on, with how far it has got.
  await expect(line("annex")).toContainText("Asked to join the team");
  await says({ step: "waits", problem: "The team's rules don't name its lead yet: workshop puts its name there first." });
  await expect(line("annex")).toContainText("workshop puts its name there first");
  await says({ step: "repository" });
  await expect(line("annex")).toContainText("Getting the team's code from GitHub");
  await expect(line("annex").getByRole("list", { name: "How far annex has got" })).toBeVisible();
  await says({
    step: "failed",
    stoppedAt: "repository",
    problem: "GitHub refused it.",
    said: "ERROR: Permission to octocat/shop.git denied to octocat. · fatal: Could not read from remote repository.",
    fix: "Ask its owner for access. Then, on annex:",
    command: "a6g projects join shop",
  });
  // Labelled as that Mac's error, with what to do in sight; what was printed there is a press away, by keyboard too.
  const wrong = line("annex").locator(".mac-error");
  await expect(wrong.locator(".whose")).toHaveText("Error from annex");
  await expect(wrong.locator(".reason")).toHaveText("GitHub refused it.");
  await expect(wrong.locator(".command code")).toHaveText("a6g projects join shop");
  await expect(wrong.locator(".said")).toBeHidden();
  await wrong.locator("summary").focus();
  await page.keyboard.press("Enter");
  await expect(wrong.locator(".said")).toHaveText(/denied to octocat\.\s+fatal: Could not read from remote repository\.$/);
  await expect(wrong.locator(".said")).toBeVisible();
  await expect(wrong).toContainText("It isn't advice");
  await expect(line("annex").getByRole("link", { name: "Ask it again" })).toHaveAttribute("href", `/t/shop/macs?machine=${ID(2)}`);
  // It went on at its own terminal: on the team, as its record says.
  await says({ step: "done" });
  await onTheTeam("annex", "worker");
  await page.reload();
  await expect(line("annex")).toContainText("builds");
  await expect(line("workshop")).toContainText("leads");
});

test("the operator limits what a Mac spends and chooses what it runs on; what can't be done from there says why", async () => {
  const { page } = admin;
  const more = async (name: string, item: string) => {
    await page.locator(`summary[aria-label="More for ${name}"]`).click();
    await line(name).getByRole("button", { name: item }).click();
    return page.getByRole("dialog");
  };
  await page.goto("/t/shop");
  const limit = await more("annex", "Limit what it spends…");
  await limit.getByLabel("A day", { exact: true }).fill("10");
  await limit.getByLabel("Code from your authenticator").fill(await code());
  await limit.getByRole("button", { name: "Set the limit" }).click();
  await expect(page.locator(".toast")).toContainText("at most $10 a day");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(line("annex")).toContainText("of $10 today");
  expect(await lastAsk("budget")).toMatchObject({ limits: { machines: { annex: { daily: 10, weekly: null } } } });

  const use = await more("annex", "Its subscriptions…");
  await use.getByRole("button", { name: "Add work to the list" }).click();
  await use.getByLabel("Code from your authenticator").fill(await code());
  await use.getByRole("button", { name: "Save this order" }).click();
  await expect(page.locator(".toast")).toContainText("The team runs on work on annex");
  expect(await lastAsk("subscriptions")).toMatchObject({ subscriptions: { use: ["work"], machine: { id: ID(2), name: "annex" } } });

  // The team's rules don't let it lead yet, which the lead puts right first. Taken back before either has begun.
  const lead = await more("annex", "Make it the lead…");
  await expect(lead).toContainText("First workshop says in the team's rules that annex may lead, and pushes that");
  await lead.getByLabel("Code from your authenticator").fill(await code());
  await lead.getByRole("button", { name: "Make it the lead" }).click();
  await expect(page.locator(".toast")).toContainText("Asked annex to lead the team");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const asked = await lastAsk();
  expect(asked).toMatchObject({ mac: { do: "lead", machine: ID(2), name: "annex" } });
  await line("annex").getByRole("button", { name: "Withdraw: annex" }).click();
  await expect(line("annex")).not.toContainText("Asked to lead the team");
  expect(await lastAsk("mac-withdrawn")).toMatchObject({ of: asked?.id });
  const leave = await more("workshop", "Take it off the team…");
  await expect(leave).toContainText("a team can't do without its lead");
  await expect(leave.getByRole("button", { name: "Take it off the team" })).toBeDisabled();
  await page.keyboard.press("Escape");
});

test("on a phone the operator takes a Mac off the team, by keyboard, and it's gone once the Mac says so", async () => {
  const { page } = admin;
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto("/t/shop/macs");
  await expect(page.getByRole("heading", { name: "Put another Mac on Shop" })).toBeVisible();
  await fits("/t/shop/macs");
  await page.goto("/t/shop");
  await fits("/t/shop");
  const more = page.locator('summary[aria-label="More for annex"]');
  await more.focus();
  await page.keyboard.press("Enter");
  const item = line("annex").getByRole("button", { name: "Take it off the team…" });
  await expect(item).toBeVisible();
  await fits("the menu");
  await item.focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("annex keeps its checkout");
  await fits("the dialog");
  await dialog.getByText("Are stopped now").click();
  await dialog.getByLabel("Code from your authenticator").fill(await code());
  await page.keyboard.press("Enter");
  await expect(page.locator(".toast")).toContainText("Asked annex to leave the team, stopping those at work there");
  expect(await lastAsk()).toMatchObject({ mac: { do: "leave", machine: ID(2), name: "annex", stop: "now" } });
  await expect(line("annex")).toContainText("Asked to leave the team");

  await store.machines?.remove("uid-annex");
  await says({ step: "done", note: "Its checkout is still in ~/code/shop-a6g." });
  await expect(line("annex")).toContainText("off the team");
  await expect(line("annex")).toContainText("Its checkout is still in ~/code/shop-a6g.");
  await fits("a Mac that left");
  await page.setViewportSize({ width: 1280, height: 720 });
});

test("a Mac that's gone for good is taken off the list, with a code", async () => {
  test.skip(process.env.E2E_OLDER_GRANTS === "1", "that database user may not remove a Mac's record, which the page says");
  const { page } = admin;
  const long = new Date(Date.now() - 3 * 86_400_000);
  await onTheTeam("annex", "worker", long);
  const { accounts } = await databases();
  await accounts.collection("machines").updateOne({ name: "annex" }, { $set: { at: long, lastSeenAt: long } });
  await page.goto("/t/shop");
  await page.locator('summary[aria-label="More for annex"]').click();
  await line("annex").getByRole("button", { name: "Take it off the team…" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("annex was not heard from for 3 days, so it can't be asked to leave");
  await dialog.getByLabel("Code from your authenticator").fill(await code());
  await dialog.getByRole("button", { name: "Take it off the team" }).click();
  await expect(page.locator(".toast")).toContainText("annex is off the team");
  expect((await store.machines?.all())?.map(({ name }) => name)).toEqual(["workshop"]);
});

test("a member sees none of it, and can't open the page", async ({ browser }) => {
  const { context, page } = await newPage(browser);
  await signInByLink(page, state().member);
  await page.goto("/t/shop");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(page.getByRole("region", { name: "Macs" })).toHaveCount(0);
  expect((await page.goto("/t/shop/macs"))?.status()).toBe(404);
  await context.close();
});
