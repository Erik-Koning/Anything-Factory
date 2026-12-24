// A check of the team's own that's the operator's to give (lib/tasks/your-checks.ts): it waits on them on Waiting on you
// and on the task's page, passes with a code, goes back with a reason, and is about exactly what they were shown. In a
// team of its own, gone after.
import { expect, type Page, test } from "@playwright/test";
import { actedControl, type Control } from "../../../lib/tasks/controls.ts";
import { newTask, nowIso, type Task } from "../../../lib/tasks/model.ts";
import { update } from "../../../lib/tasks/store.ts";
import { closeMongo } from "../../server/db.ts";
import { storeFor } from "../../server/factory.ts";
import { closeDatabases, freshCode, keepWorld, newPage, readsOnAPhone, signInAsAdmin, state } from "./helpers.ts";

test.describe.configure({ mode: "serial" });

const TEAM = "legal";
const SHA = "3f9c2e1d0aa1b2c3d4e5f60718293a4b5c6d7e8f";
let page: Page;
let putBack: () => Promise<void>;
let task: Task;
const store = () => storeFor(TEAM);
const asks = async (): Promise<Control[]> => (await store().controls.all()).filter((c) => c.kind === "action");
const card = () => page.getByRole("region", { name: "Your check: The legal words" });

test.beforeAll(async ({ browser }) => {
  putBack = await keepWorld([]);
  await store().publish({
    name: TEAM,
    title: "Legal",
    mode: "finish",
    approval: { mode: "operator", maxSize: "M", findings: "planner" },
    roles: ["planner", "builder", "reviewer"],
    branch: "main",
    factory: "0.8.37",
    publishedAt: nowIso(),
  });
  await store().report({ state: "active", planner: "running", members: { builder: 1 }, at: nowIso() });
  const check = { check: "words", title: "The legal words", before: "merging" as const, subject: "a6g/b1-terms", sha: SHA };
  task = await store().tasks.create({
    ...newTask({ team: TEAM, title: "Rewrite the terms", kind: "feature", status: "approved", by: "planner" }),
    status: "review",
    branch: "a6g/b1-terms",
    sha: SHA,
    yourChecks: [{ ...check, brief: "Read the refund part as a customer would.", at: nowIso() }],
  });
  ({ page } = await newPage(browser));
  await signInAsAdmin(page);
});
test.afterAll(async () => {
  await putBack();
  await closeMongo();
  await closeDatabases();
});

test("it waits on the operator: counted, with what to look at", async () => {
  await page.goto(`/t/${TEAM}/inbox`);
  await expect(card()).toContainText("Read the refund part as a customer would.");
  await expect(card()).toContainText("a6g/b1-terms at 3f9c2e1d0, before it merges");
  await expect(page.getByRole("navigation", { name: "Team" }).getByRole("link", { name: /Waiting on you\s*1/ })).toBeVisible();
  await readsOnAPhone(page, `/t/${TEAM}/inbox`);
  await page.goto("/inbox");
  await expect(card()).toBeVisible();
  await page.goto("/");
  await expect(page.getByText("checks only you can give.")).toBeVisible();
});

test("sending it back takes a reason and no code; passing takes a code, and is what its Mac is asked to record", async () => {
  await page.goto(`/t/${TEAM}/tasks/${task.id}`);
  await card().getByRole("button", { name: "Send it back" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Say what's wrong, so it can be put right." })).toBeVisible();
  const code = card().getByLabel(/Code from your authenticator/);
  await code.fill("000000");
  await card().getByRole("button", { name: "It passes" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "That code isn't right" })).toBeVisible();
  expect(await asks()).toHaveLength(0);
  await code.fill(await freshCode(page, state().admin.totpURI));
  await card().getByRole("button", { name: "It passes" }).click();
  await expect(page.getByRole("status").filter({ hasText: 'Asked to record that "The legal words" passed on a6g/b1-terms at 3f9c2e1d0' })).toBeVisible();
  const [ask] = await asks();
  expect(ask).toMatchObject({
    action: "check",
    check: { task: task.id, check: "words", title: "The legal words", subject: "a6g/b1-terms", sha: SHA, verdict: "pass", note: "" },
  });
  expect(ask?.sig, "signed, as its Mac asks for").toBeTruthy();
  // Not twice while its Mac is on it: the card says so in place of the form, and then what its Mac made of it.
  await expect(card()).toContainText("The team's Mac does it within a minute.");
  await expect(card().getByRole("button", { name: "It passes" })).toHaveCount(0);
  await store().controls.create(actedControl(TEAM, "mac", { of: ask?.id ?? "", outcome: "failed", said: "a6g/b1-terms has moved since" }));
  await page.reload();
  await expect(card()).toContainText("a6g/b1-terms has moved since");
  await expect(card().getByRole("button", { name: "It passes" })).toBeVisible();
});

test("what changed since the page was opened isn't judged by it; a new commit is asked about afresh", async () => {
  await page.goto(`/t/${TEAM}/inbox`);
  const next = "a".repeat(40);
  await update(store().tasks, task.id, (t) => ({ ...t, sha: next, yourChecks: (t.yourChecks ?? []).map((c) => ({ ...c, sha: next })) }));
  await card()
    .getByLabel(/What you found/)
    .fill("The refund part is wrong.");
  await card().getByRole("button", { name: "Send it back" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "changed after this page was loaded" })).toBeVisible();
  await page.reload();
  await card()
    .getByLabel(/What you found/)
    .fill("The refund part is wrong.");
  await card().getByRole("button", { name: "Send it back" }).click();
  await expect(page.getByRole("status").filter({ hasText: '"The legal words" found issues on a6g/b1-terms at aaaaaaaaa' })).toBeVisible();
  expect((await asks()).at(-1)?.check).toMatchObject({ verdict: "issues", sha: next, note: "The refund part is wrong." });
  // Its Mac records it, and nothing waits any more.
  await update(store().tasks, task.id, (t) => ({ ...t, status: "approved" as const, yourChecks: [] }));
  await page.goto(`/t/${TEAM}/inbox`);
  await expect(page.getByText("Nothing is waiting on you here.")).toBeVisible();
});
