// Who does each hand-off, shown and changed on a team's own page (app/t/[team]/map, lib/tasks/map.ts), in a world of its
// own beside the main story's: a team, Relay, whose map is read from a real team folder by the factory's own code, as
// its Mac reports it. Trying a change takes no code and is only an ask; saving one takes a code, and where an
// organisation says so, a second person's too. Everything it made is removed after.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { loadTeam } from "../../../lib/config.ts";
import { mapView } from "../../../lib/maps.ts";
import { actedControl, type Control } from "../../../lib/tasks/controls.ts";
import type { MapView } from "../../../lib/tasks/map.ts";
import { nowIso } from "../../../lib/tasks/model.ts";
import { closeMongo } from "../../server/db.ts";
import { storeFor } from "../../server/factory.ts";
import { changeOrganisation, createOrganisation, moveTeam } from "../../server/organisations.ts";
import { closeDatabases, type Enrolled, enrolled, freshCode, keepWorld, newPage, readsOnAPhone, signInAs, signInAsAdmin, state } from "./helpers.ts";

test.describe.configure({ mode: "serial" });

const TEAM = "relay";
const DEE = { email: "dee@relay.example", ip: "203.0.113.71" };
const EVA = { email: "eva@relay.example", ip: "203.0.113.72" };
let dir: string;
let view: MapView;
let operator: Page;
let people: { dee: Enrolled; eva: Enrolled };
let putBack: () => Promise<void>;

const relay = () => storeFor(TEAM);
const asks = async (): Promise<Control[]> => (await relay().controls.all()).filter((c) => c.kind === "action");
const said = (page: Page, words: string | RegExp) => expect(page.getByRole("status").filter({ hasText: words }).first()).toBeVisible();
const refused = (page: Page, words: string | RegExp) => expect(page.getByRole("alert").filter({ hasText: words }).first()).toBeVisible();
const rule = (page: Page, title: string) => page.getByRole("listitem").filter({ has: page.getByText(title, { exact: true }) });
const report = (map: MapView | undefined) => relay().report({ state: "active", planner: "running", members: {}, at: nowIso(), ...(map ? { map } : {}) });
const saysIt = async (of: Control | undefined, outcome: "done" | "failed", words: string) =>
  relay().controls.create(actedControl(TEAM, "relay-mac", { of: of?.id ?? "", outcome, said: words }));

test.beforeAll(async ({ browser }) => {
  putBack = await keepWorld([DEE.email, EVA.email]);
  dir = mkdtempSync(join(tmpdir(), "a6g-map-"));
  mkdirSync(join(dir, ".a6g"));
  const roles = { planner: {}, builder: {}, reviewer: {}, approver: {}, "security-reviewer": {} };
  const team = { name: TEAM, title: "Relay", owner: "op@example.com", branch: "a6g/next", board: "tasks", roles, gate: { full: "true", quick: "true" } };
  writeFileSync(join(dir, ".a6g", "team.json"), JSON.stringify(team));
  writeFileSync(join(dir, ".a6g", "handoffs.json"), JSON.stringify({ extends: "flow", mode: "shadow" }));
  view = mapView(dir, join(dir, ".a6g", "run"), loadTeam(dir, { strict: false }));
  expect(view.problem).toBeNull();
  await relay().publish({
    name: TEAM,
    title: "Relay",
    mode: "finish",
    approval: { mode: "operator", maxSize: "M", findings: "planner" },
    roles: Object.keys(roles),
    branch: "main",
    factory: "0.8.37",
    publishedAt: nowIso(),
  });
  await report(undefined);
  ({ page: operator } = await newPage(browser));
  await signInAsAdmin(operator);
});
test.afterAll(async () => {
  await putBack();
  rmSync(dir, { recursive: true, force: true });
  await closeMongo();
  await closeDatabases();
});

test("a team whose Mac doesn't report its map says so, and how to see it there", async () => {
  await operator.goto(`/t/${TEAM}/map`);
  await expect(operator.getByText("The team's Mac hasn't said who does each hand-off")).toBeVisible();
  await expect(operator.getByText(`a6g handoffs ${TEAM}`)).toBeVisible();
  await expect(operator.getByRole("button", { name: "Save the map" })).toHaveCount(0);
});

test("the map says who does each hand-off, from the settings, which stay marked", async () => {
  await report(view);
  await operator.goto(`/t/${TEAM}/settings`);
  await operator.getByRole("link", { name: /What code does, what the planner decides/ }).click();
  await expect(operator).toHaveURL(new RegExp(`/t/${TEAM}/map$`));
  await expect(operator.getByRole("navigation", { name: "Team" }).getByRole("link", { name: "Settings" })).toHaveAttribute("aria-current", "page");
  // Every hand-off the map has is there, once, with who does it.
  for (const r of view.rules) {
    const row = operator.locator(`#rule-${r.id}`);
    await expect(row, r.id).toContainText(r.title);
    await expect(row.locator(".chip.who"), r.id).toHaveText(r.by === "Planner" ? "The planner" : r.by);
    await expect(row.getByText("Change", { exact: true }), r.id).toHaveCount(r.may.length ? 1 : 0);
  }
  await expect(operator.getByRole("region", { name: "What no map changes" }).getByRole("listitem")).toHaveCount(view.floors.length);
  await expect(operator.getByRole("radio", { name: /^Shadow/ })).toBeChecked();
  await expect(operator.getByText("Nothing yet: choose something above.")).toBeVisible();
});

test("a change is tried on the team's history with no code, and what it found is shown", async () => {
  await operator.getByRole("radio", { name: /^On/ }).check();
  const merge = operator.locator("#rule-merge");
  await merge.getByText("Change", { exact: true }).click();
  await merge.getByLabel("medium").check();
  await expect(merge).toContainText("The planner takes it for medium or high risk");
  await expect(merge.getByText("not saved yet")).toBeVisible();
  const changes = operator.getByRole("region", { name: "What changes" });
  await expect(changes.getByRole("listitem")).toHaveCount(2);
  await changes.getByRole("button", { name: "Try it on the team's history first" }).click();
  await said(operator, "Trying it on the team's history, which changes nothing.");
  const [ask] = await asks();
  expect(ask).toMatchObject({
    action: "map",
    by: expect.stringMatching(/^web:s\d+$/),
    map: { only: "try", base: view.hash, mode: "on", rules: { merge: { risks: ["medium", "high"] } } },
  });
  // The change stays in the form while the Mac plays it back, and nothing more can be asked until it has.
  await expect(changes.getByRole("listitem")).toHaveCount(2);
  await expect(changes.getByText("One is on its way to the team's Mac")).toBeVisible();
  await expect(changes.getByRole("button")).toHaveCount(0);
  await saysIt(ask, "done", "3 of 40 merges would have gone to the planner instead.");
  const found = operator.getByRole("region", { name: "What was asked" });
  await expect(found.getByText("3 of 40 merges would have gone to the planner instead.")).toBeVisible({ timeout: 20_000 });
  await expect(found).toContainText("Asked to try a change to who does each hand-off");
  await expect(operator.getByRole("radio", { name: /^On/ }), "still chosen").toBeChecked();
});

test("saving it takes a code, and the ask is what the page said", async () => {
  const changes = operator.getByRole("region", { name: "What changes" });
  await changes.getByLabel(/Code from your authenticator/).fill("000000");
  await changes.getByRole("button", { name: "Save the map" }).click();
  await refused(operator, "That code isn't right");
  expect(await asks(), "nothing was asked").toHaveLength(1);
  await changes.getByLabel(/Code from your authenticator/).fill(await freshCode(operator, state().admin.totpURI));
  await changes.getByRole("button", { name: "Save the map" }).click();
  await said(operator, "Asked: Turn it on; ");
  const ask = (await asks()).at(-1);
  expect(ask?.map).toEqual({ base: view.hash, mode: "on", rules: { merge: { risks: ["medium", "high"] } } });
  // The Mac writes it to the team's file as the operator would, and reports the map it is now.
  writeFileSync(
    join(dir, ".a6g", "handoffs.json"),
    JSON.stringify({ extends: "flow", mode: "on", handoffs: { merge: { unless: { risk: ["medium", "high"] } } } })
  );
  const now = mapView(dir, join(dir, ".a6g", "run"), loadTeam(dir, { strict: false }));
  expect(now.hash).not.toBe(view.hash);
  view = { ...now, back: true };
  await report(view);
  await saysIt(ask, "done", "The map is changed.");
  await expect(operator.locator("#rule-merge").getByText("this team's own")).toBeVisible({ timeout: 20_000 });
  await expect(operator.getByText("Nothing yet: choose something above.")).toBeVisible();
});

test("a page opened before the map changed is refused, and says why", async () => {
  await operator.goto(`/t/${TEAM}/map`);
  await operator.getByRole("radio", { name: /^Off/ }).check();
  const moved = { ...view, hash: "another" };
  await report(moved);
  const changes = operator.getByRole("region", { name: "What changes" });
  await changes.getByRole("button", { name: "Try it on the team's history first" }).click();
  await refused(operator, "The map changed since you opened it");
  expect(await asks()).toHaveLength(2);
  await report(view);
});

test("going back to the version before is one button and a code", async () => {
  await operator.goto(`/t/${TEAM}/map`);
  const back = operator.getByRole("region", { name: "Go back" });
  await back.getByLabel("Code from your authenticator").fill(await freshCode(operator, state().admin.totpURI));
  await back.getByRole("button", { name: "Go back to the version before" }).click();
  await said(operator, "Asked: Back to the version before.");
  const ask = (await asks()).at(-1);
  expect(ask?.map).toEqual({ base: view.hash, back: true });
  await saysIt(ask, "failed", "Someone was changing the file on the Mac.");
});

test("a check and a schedule of the team's own are added, from what it has, and taken away again", async () => {
  await operator.goto(`/t/${TEAM}/map`);
  const checks = operator.getByRole("region", { name: "This team's own checks" });
  const changes = operator.getByRole("region", { name: "What changes" });
  await checks.getByRole("button", { name: "Add a check" }).click();
  await expect(changes).toContainText('Not yet: the check "you add"');
  await checks.getByLabel("Name", { exact: true }).fill("Legal words");
  await checks.getByLabel(/^Only for files under/).fill("terms/, app/legal");
  await checks.getByLabel(/^What it says/).fill("Read the refund part as a customer would.");
  await expect(changes.getByRole("listitem")).toHaveText(
    'Add the check "Legal words": before work merges, ask you, only for files under terms/ or app/legal, it says "Read the refund part as a customer would."'
  );
  const times = operator.getByRole("region", { name: "Set off by time" });
  await times.getByRole("button", { name: "Add a schedule" }).click();
  await times.getByRole("group", { name: "A new schedule" }).getByLabel("Name", { exact: true }).fill("Old packages");
  // It goes by its name from then on.
  const fresh = times.getByRole("group", { name: "Old packages" });
  await fresh.getByLabel("Every").selectOption("merges");
  await fresh.getByLabel("What it does").selectOption("file updates");
  await expect(times).toContainText("They're files in the team's repository");
  await changes.getByLabel(/Code from your authenticator/).fill(await freshCode(operator, state().admin.totpURI));
  await changes.getByRole("button", { name: "Save the map" }).click();
  await said(operator, 'Asked: Add the check "Legal words"');
  const ask = (await asks()).at(-1);
  expect(ask?.map?.checks?.["legal-words"]).toMatchObject({ add: true, before: "merging", do: "ask operator", path: ["terms/", "app/legal"] });
  expect(ask?.map?.schedules).toEqual({ "old-packages": { add: true, title: "Old packages", every: "10 merges", do: "file updates" } });
  await saysIt(ask, "done", "It's in the map.");
  // As its Mac reports it then: there to change, and to take away.
  const own = view.own ?? { checks: {}, schedules: {}, may: { approved: [], merging: [], schedule: [] } };
  const legal = {
    title: "Legal words",
    before: "merging",
    do: "ask operator",
    does: "ask you",
    path: ["terms/"],
    risk: [],
    also: null,
    brief: null,
  } as const;
  await report({ ...view, own: { ...own, checks: { "legal-words": { ...legal, path: ["terms/"], risk: [] } } } });
  await operator.goto(`/t/${TEAM}/map`);
  const row = operator.locator("#check-legal-words");
  await expect(row).toContainText("Before work merges: ask you, only for files under terms/");
  await row.getByText("Change", { exact: true }).click();
  await row.getByRole("button", { name: "Take away Legal words" }).click();
  await expect(changes.getByRole("listitem")).toHaveText('Take away the check "Legal words"');
  await report(view);
});

test("another starting point is saved on its own, and a map that doesn't hold up can't be changed", async () => {
  await operator.goto(`/t/${TEAM}/map`);
  await operator.getByLabel("It starts from").selectOption("regulated");
  await expect(operator.getByText("To change a single hand-off too, save this first.")).toBeVisible();
  await expect(operator.getByText("Change", { exact: true })).toHaveCount(0);
  await expect(operator.getByRole("region", { name: "What changes" }).getByRole("listitem")).toHaveCount(1);
  await report({ ...view, problem: "handoffs.merge.by: nobody" });
  await operator.reload();
  await expect(operator.getByText(/doesn't hold up, so the default is in force/)).toBeVisible();
  await operator.getByRole("radio", { name: /^Off/ }).check();
  await expect(operator.getByRole("button", { name: "Save the map" })).toHaveCount(0);
  await report(view);
});

test("it reads on a phone, and works from the keyboard", async () => {
  await readsOnAPhone(operator, `/t/${TEAM}/map`);
  await operator.goto(`/t/${TEAM}/map`);
  const review = operator.locator("#rule-review");
  await expect(async () => {
    await review.locator("summary").focus();
    await operator.keyboard.press("Enter");
    await expect(review.getByLabel("Who does it")).toBeVisible({ timeout: 1000 });
  }).toPass();
  await review.getByLabel("Who does it").focus();
  await operator.keyboard.press("t");
  await expect(review.locator(".chip.who")).toHaveText("The planner");
  await expect(operator.getByRole("region", { name: "What changes" }).getByRole("listitem")).toHaveCount(1);
});

test("where an organisation asks for two people, it waits for the second; and it opens for no one else", async ({ browser }) => {
  people = { dee: await enrolled(DEE.email, "Dee Relay", DEE.ip), eva: await enrolled(EVA.email, "Eva Relay", EVA.ip) };
  await createOrganisation("relays", "Relays");
  await moveTeam(TEAM, "relays");
  await changeOrganisation("relays", (o) => {
    o.people = { [people.dee.id]: "admin", [people.eva.id]: "member" };
  });
  const { page: dee } = await newPage(browser, { ip: DEE.ip });
  const { page: eva } = await newPage(browser, { ip: EVA.ip });
  await signInAs(dee, people.dee);
  await signInAs(eva, people.eva);
  // A member of the team reads its work, not its rules.
  expect((await eva.request.get(`/t/${TEAM}`)).status()).toBe(200);
  expect((await eva.request.get(`/t/${TEAM}/map`)).status()).toBe(404);
  await changeOrganisation("relays", (o) => {
    o.rights = { rules: { people: [people.dee.id, people.eva.id], groups: [], two: true, since: nowIso() } };
  });
  const before = (await asks()).length;
  await dee.goto(`/t/${TEAM}/map`);
  await dee.getByRole("radio", { name: /^Shadow/ }).check();
  const changes = dee.getByRole("region", { name: "What changes" });
  await changes.getByLabel(/Code from your authenticator/).fill(await freshCode(dee, people.dee.totpURI));
  await changes.getByRole("button", { name: "Save the map" }).click();
  await said(dee, "Relays asks for two people");
  expect(await asks(), "nothing was asked of the Mac yet").toHaveLength(before);
  await eva.goto("/approvals");
  const waiting = eva.getByRole("region", { name: /change who does each hand-off/i });
  await expect(waiting).toContainText("Turn it to shadow");
  await waiting.getByLabel("Code from your authenticator").fill(await freshCode(eva, people.eva.totpURI));
  await waiting.getByRole("button", { name: /^Agree/ }).click();
  await expect(eva.getByText("Nothing waits for a second person's yes.")).toBeVisible();
  const ask = (await asks()).at(-1);
  expect(ask?.map).toEqual({ base: view.hash, mode: "shadow" });
  await dee.context().close();
  await eva.context().close();
});
