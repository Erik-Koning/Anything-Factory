// What the site says of how a task is made: what must be true for it to be done, its throwaway versions and which was
// picked, the small findings built on one branch, and one held out of code's hands; and, on the overview, how the team's
// app reaches its people. In a team of its own, gone after.
import { expect, type Page, test } from "@playwright/test";
import { newTask, nowIso, type Task } from "../../../lib/tasks/model.ts";
import { update } from "../../../lib/tasks/store.ts";
import { closeMongo } from "../../server/db.ts";
import { storeFor } from "../../server/factory.ts";
import { closeDatabases, keepWorld, newPage, readsOnAPhone, signInAsAdmin } from "./helpers.ts";

test.describe.configure({ mode: "serial" });

const TEAM = "maker";
let page: Page;
let putBack: () => Promise<void>;
const add = (fields: Partial<Task> & Pick<Task, "title" | "kind">): Promise<Task> =>
  storeFor(TEAM).tasks.create({ ...newTask({ team: TEAM, by: "planner", status: "approved", title: fields.title, kind: fields.kind }), ...fields });

test.beforeAll(async ({ browser }) => {
  putBack = await keepWorld([]);
  await storeFor(TEAM).publish({
    name: TEAM,
    title: "Maker",
    mode: "finish",
    approval: { mode: "operator", maxSize: "M", findings: "planner" },
    roles: ["planner", "builder", "reviewer"],
    branch: "main",
    factory: "0.8.37",
    publishedAt: nowIso(),
  });
  ({ page } = await newPage(browser));
  await signInAsAdmin(page);
});
test.afterAll(async () => {
  await putBack();
  await closeMongo();
  await closeDatabases();
});

test("a task says what must be true for it to be done, and its versions while they're made and once one is picked", async () => {
  const at = nowIso();
  const version = (n: number, idea: string) => ({ n, idea, branch: `a6g/b1-prototype-${n}`, at });
  const task = await add({
    title: "Rethink the basket",
    kind: "feature",
    criteria: ["A guest's basket is there after a reload", "An empty basket says what to do next"],
    prototype: {
      want: 2,
      why: "The basket is most of the shop",
      by: "planner",
      at,
      versions: [
        {
          ...version(1, "A drawer over the page"),
          in: at,
          sha: "3f9c2e1d0aa1b2c3d4e5f60718293a4b5c6d7e8f",
          see: "open /basket?v=1",
          walk: [{ did: "Added a mug", saw: "The drawer opened" }],
        },
        version(2, "A page of its own"),
      ],
    },
  });
  await page.goto(`/t/${TEAM}/tasks/${task.id}`);
  const first = page.getByRole("article");
  await expect(first.getByRole("listitem").filter({ hasText: "A guest's basket is there after a reload" })).toBeVisible();
  await expect(first.getByText("prototypes: 1 of 2")).toBeVisible();
  const versions = page.getByRole("region", { name: "Throwaway versions" });
  await expect(versions).toContainText("The basket is most of the shop. 2 were asked for. Nobody builds it until they're in");
  await expect(versions.getByRole("listitem").filter({ hasText: "2. A page of its own" })).toContainText("being made");
  await expect(versions.getByText("To see it: open /basket?v=1")).toBeVisible();
  await versions.getByText("Going through it").click();
  await expect(versions.getByText("Added a mug: The drawer opened")).toBeVisible();
  await readsOnAPhone(page, `/t/${TEAM}/tasks/${task.id}`);
  // On the board it's marked too.
  await page.goto(`/t/${TEAM}/board`);
  await expect(page.getByText("prototypes: 1 of 2")).toBeVisible();
  const store = storeFor(TEAM).tasks;
  await update(store, task.id, (t) => ({
    ...t,
    prototype: t.prototype ? { ...t.prototype, picked: { n: 1, why: "It keeps the page in sight.", by: "operator", at } } : null,
  }));
  await page.goto(`/t/${TEAM}/tasks/${task.id}`);
  await expect(versions).toContainText("Version 1 was picked: It keeps the page in sight.");
  await expect(versions.getByRole("listitem").filter({ hasText: "1. A drawer over the page" }).first()).toContainText("picked");
});

test("findings built on one branch name each other", async () => {
  const lead = await add({ title: "Trim the footer", kind: "bug" });
  const other = await add({ title: "Trim the header", kind: "bug" });
  const at = nowIso();
  const store = storeFor(TEAM).tasks;
  await update(store, lead.id, (t) => ({ ...t, group: { lead: lead.id, with: [other.id], by: "planner", at } }));
  await update(store, other.id, (t) => ({ ...t, group: { lead: lead.id, by: "planner", at } }));
  await page.goto(`/t/${TEAM}/tasks/${lead.id}`);
  await expect(page.getByRole("region", { name: "Where it stands" })).toContainText(`Built with#${other.id} Trim the header`);
  await page
    .getByRole("region", { name: "Where it stands" })
    .getByRole("link", { name: /Trim the header/ })
    .click();
  await expect(page.getByRole("region", { name: "Where it stands" })).toContainText(`Built on the branch of#${lead.id} Trim the footer`);
});

test("a task held out of code's hands says so on its page and the board, and what gives it back", async () => {
  const task = await add({
    title: "Move the till",
    kind: "feature",
    handsOff: { by: "operator", at: nowIso(), reason: "The bank's rules may change this week." },
  });
  await page.goto(`/t/${TEAM}/tasks/${task.id}`);
  const first = page.getByRole("article");
  await expect(first.getByText("Held out of code's hands by the operator: The bank's rules may change this week.")).toBeVisible();
  await expect(first.getByText(`a6g task hands-on ${task.id}`)).toBeVisible();
  await expect(first.getByText("held out of code's hands", { exact: true })).toBeVisible();
  await readsOnAPhone(page, `/t/${TEAM}/tasks/${task.id}`);
  await page.goto(`/t/${TEAM}/board`);
  await expect(page.getByText("held out of code's hands", { exact: true })).toBeVisible();
  // The graph too, where a phone has it as a list.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/t/${TEAM}/graph`);
  await expect(page.getByRole("main").getByRole("listitem").filter({ hasText: "Move the till" }).first()).toContainText("held out of code's hands");
  await page.setViewportSize({ width: 1280, height: 720 });
});

test("the overview says how the app reaches its people: what's live, what's up, what goes wrong, and nothing to press", async () => {
  await storeFor(TEAM).report({
    state: "active",
    planner: "running",
    members: { builder: 1 },
    at: nowIso(),
    releases: {
      live: { id: "r1", commit: "a".repeat(40), at: nowIso(), machine: "studio", how: "live" },
      last: [{ id: "r2", commit: "b".repeat(40), at: nowIso(), how: "taken back", why: "its health check failed 2 times" }],
      previews: [
        { shows: "a6g/b1-basket", task: null, sha: "c".repeat(40), at: nowIso(), state: "up", url: "https://b1.example.com/a/long/address/for/a/phone" },
      ],
      faults: [{ id: "f1", title: "TypeError: Cannot read properties of undefined (reading 'total')", count: 12, last: nowIso(), task: null }],
      rehearsals: [{ what: "restore", ok: true, at: nowIso(), said: "restored in 3 s" }],
    },
  });
  await page.goto(`/t/${TEAM}`);
  const panel = page.getByRole("region", { name: "Releases" });
  await expect(panel).toContainText("r1, aaaaaaaaa");
  await expect(panel).toContainText("its health check failed 2 times");
  await expect(panel.getByRole("link", { name: /b1\.example\.com/ })).toBeVisible();
  await expect(panel).toContainText("12 times");
  await expect(panel.getByText("went well")).toBeVisible();
  await expect(panel.getByRole("button")).toHaveCount(0);
  await readsOnAPhone(page, `/t/${TEAM}`);
});
