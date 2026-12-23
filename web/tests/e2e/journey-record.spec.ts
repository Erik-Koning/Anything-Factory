// A journey's record on its task's page (server/journey-view.ts): people across, states down, what's missing named, then
// its panel, on a desktop and a phone.
import { expect, test } from "@playwright/test";
import { type JourneyRecord, type JourneyWhole, newWhole, recordFrom } from "../../../lib/tasks/journey.ts";
import { newTask, type Task } from "../../../lib/tasks/model.ts";
import { closeDatabases, databases, signInAsAdmin } from "./helpers.ts";

test.afterAll(async () => {
  await closeDatabases();
});

const said = (sees: string) => ({ sees, next: "pay, or go back to the list", told: "the page says it" });
const record = recordFrom({
  goal: "somebody gives one thing and knows what happens next",
  people: [
    { id: "donor", who: "a first-time giver on a phone", wants: "to give one thing", knows: "the address", opens: "/", device: "phone" },
    { id: "charity", who: "the charity's desk", wants: "to know what's coming", knows: "their sign-in", opens: "/charity", device: "desktop" },
    { id: "receiver", who: "the person it's for", wants: "to know it's coming", knows: "their page", opens: "/mine", walks: false },
  ],
  states: [
    {
      id: "start",
      kind: "start",
      what: "Nothing chosen yet",
      cells: {
        donor: said("three needs, each with its price"),
        charity: "not involved: nothing is given yet",
        receiver: "not involved: nothing is given yet",
      },
    },
    {
      id: "refused",
      kind: "stop",
      what: "The card is refused",
      cells: {
        donor: said("that nothing was charged, and why"),
        charity: "not involved: nothing was promised",
        receiver: "not involved: nothing was promised",
      },
    },
    { id: "given", kind: "end", what: "The gift is ordered", cells: { donor: said("the order's number"), charity: said("the gift in today's list") } },
  ],
  measure: { what: "gifts finished out of gifts begun", where: "the admin page" },
  varies: [{ id: "how-many", what: "how many are given", values: ["one", "five of the same"] }],
  leaves: ["monthly gifts"],
}) as JourneyRecord;
const sha = "a".repeat(40);
const journey: JourneyWhole = {
  ...newWhole(["walker", "tester"]),
  record,
  reads: [{ role: "tester", edition: 1, at: new Date().toISOString(), checked: "every state", gaps: [] }],
  verdicts: [
    {
      seat: "walker:donor",
      verdict: "issues",
      did: "Went from the home page to the pay page on a phone, twice",
      found: ["941"],
      sha,
      covers: ["941"],
      edition: 1,
      round: 1,
      at: new Date().toISOString(),
    },
  ],
};

test("a journey shows who is in it, what each meets in every state, what's missing, and where its panel stands", async ({ page }) => {
  const { graph } = await databases();
  const put = async (id: string, fields: Partial<Task>) => {
    const task = { ...newTask({ team: "shop", title: "Give one thing", kind: "journey", status: "approved", by: "planner" }), ...fields, id, version: 1 };
    await graph.collection("tasks").insertOne({ _id: `shop:${id}`, ...task } as never);
  };
  await put("940", { journey });
  await put("941", { title: "The total leaves out shipping", kind: "bug", severity: "major", parent: "940", status: "approved" });

  await signInAsAdmin(page);
  await page.goto("/t/shop/tasks/940");
  const panel = page.getByRole("region", { name: "The whole journey" });
  await expect(panel).toBeVisible();
  await expect(panel).toContainText("somebody gives one thing and knows what happens next");
  await expect(panel.getByRole("columnheader")).toHaveText([/State/, /donor/, /charity/, /receiver/]);
  await expect(panel.getByRole("row", { name: /The card is refused/ })).toContainText("that nothing was charged, and why");
  await expect(panel.getByRole("row", { name: /The gift is ordered/ })).toContainText("nothing said yet");
  await expect(panel.getByRole("row", { name: /The gift is ordered/ })).not.toContainText("not involved");
  await expect(panel.getByRole("heading", { name: "Missing from it" })).toBeVisible();
  await expect(panel).toContainText("holds it");
  await expect(panel).toContainText("Went from the home page to the pay page on a phone, twice");
  await panel.getByText("What differs from one time to the next").click();
  await expect(panel.getByText("how many are given: one, five of the same")).toBeVisible();
  await panel.screenshot({ path: test.info().outputPath("desktop.png") });

  // On a phone the record scrolls in itself; the page doesn't.
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await panel.screenshot({ path: test.info().outputPath("phone.png") });
});
