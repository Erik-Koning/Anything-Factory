// The status page: what works and what doesn't, the worst first, and only of the teams and machines its reader sees.
import { expect, type Page, test } from "@playwright/test";
import { nowIso } from "../../../lib/tasks/model.ts";
import { closeMongo } from "../../server/db.ts";
import { storeFor } from "../../server/factory.ts";
import { closeDatabases, databases, keepWorld, newPage, readsOnAPhone, signInAsAdmin, signInByLink } from "./helpers.ts";

test.describe.configure({ mode: "serial" });

const TEAM = "stalled";
let page: Page;
let putBack: () => Promise<void>;
const part = (on: Page, name: string) =>
  on
    .getByRole("main")
    .getByRole("listitem")
    .filter({ has: on.getByRole("heading", { name, exact: true }) });

test.beforeAll(async ({ browser }) => {
  putBack = await keepWorld([]);
  await storeFor(TEAM).publish({
    name: TEAM,
    title: "Stalled",
    mode: "finish",
    approval: { mode: "operator", maxSize: "M", findings: "planner" },
    roles: ["planner", "builder", "reviewer"],
    branch: "main",
    factory: "0.8.37",
    publishedAt: nowIso(),
  });
  const { graph } = await databases();
  const long = new Date(Date.now() - 3 * 3600_000).toISOString();
  await graph.collection("teams").updateOne({ name: TEAM }, { $set: { status: { at: long, state: "active", planner: null, members: [] } } });
  ({ page } = await newPage(browser));
  await signInAsAdmin(page);
});
test.afterAll(async () => {
  await putBack();
  await closeMongo();
  await closeDatabases();
});

test("a team no machine runs is down, and comes first", async () => {
  await page.goto("/status");
  await expect(page.getByRole("heading", { level: 1, name: "Status" })).toBeVisible();
  await expect(part(page, "Stalled")).toContainText("down");
  await expect(part(page, "Stalled")).toContainText("No machine runs it: its lead stopped reporting.");
  await expect(page.getByRole("main").getByRole("listitem").first()).toContainText("down");
  await expect(part(page, "The site's database")).toContainText("answers");
  await readsOnAPhone(page, "/status");
});

test("a member reads of their own team, and of no other", async ({ browser }) => {
  const { context, page: member } = await newPage(browser, { ip: "203.0.113.91" });
  // Not Bea: security.spec.ts has turned an authenticator on for her by now.
  await signInByLink(member, "blake@example.com");
  await member.goto("/status");
  await expect(member.getByRole("heading", { level: 1, name: "Status" })).toBeVisible();
  await expect(part(member, "The site's database")).toBeVisible();
  await expect(member.getByRole("main")).not.toContainText(/stalled/i);
  await context.close();
});

test("someone signed out is asked to sign in", async ({ browser }) => {
  const { context, page: nobody } = await newPage(browser, { ip: "203.0.113.92" });
  await nobody.goto("/status");
  await expect(nobody).toHaveURL(/\/sign-in/);
  await context.close();
});
