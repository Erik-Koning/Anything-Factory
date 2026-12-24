// What the app checklist asks of the tests: one for each acceptance criterion, an assertion in each, Safari on a phone,
// and pages within their budgets (lib/criteria.ts, lib/suite.ts suiteProjects, lib/commands/pages.ts speedOf).
import { a6g, baseTeam, makeRepo, ROOT, tmp, write } from "./helpers.ts";
import assert from "node:assert/strict";
import { symlinkSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { userInfo } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { browserProblem } from "../lib/browser.ts";
import { speedOf } from "../lib/commands/pages.ts";
import { loadTeam } from "../lib/config.ts";
import { criteriaFrom, criteriaNow, hollowTests, readTests } from "../lib/criteria.ts";
import { resolveApp } from "../lib/ready.ts";
import { phoneSafari, type SpecResult, suiteProjects, type SuiteRecord } from "../lib/suite.ts";
import { newTask, type Task } from "../lib/tasks/model.ts";
import { openTeamStore } from "../lib/tasks/ops.ts";
import { fileFailures } from "../lib/verify.ts";

process.env.PLAYWRIGHT_BROWSERS_PATH ??= join(userInfo().homedir, "Library", "Caches", "ms-playwright");
const noBrowser = browserProblem();

const task = (fields: Partial<Task> & { id: string }): Task => ({
  ...newTask({ team: "fixture", title: `task ${fields.id}`, kind: "feature", status: "done", by: "planner", ...fields }),
  version: 1,
  ...fields,
});
const spec = (title: string, outcome: SpecResult["outcome"], ...tags: string[]): SpecResult => ({
  id: title,
  file: "e2e/a.spec.ts",
  title,
  project: "",
  tags,
  outcome,
});
const run = (specs: SpecResult[], more: Partial<SuiteRecord> = {}): SuiteRecord => ({
  commit: "c",
  at: "2026-12-01T00:00:00.000Z",
  ran: true,
  timedOut: false,
  status: 0,
  specs,
  errors: [],
  ...more,
});

describe("one test for each acceptance criterion", () => {
  test("a criterion is shown by a test with its tag: passed in the newest run, or anywhere the gate runs", () => {
    const refund = task({ id: "12", criteria: ["over the total is refused", "the customer is told", "it's logged"] });
    const missing = (record: SuiteRecord | null, elsewhere: string[] = []) => criteriaNow([refund], record, new Set(elsewhere)).map((c) => c.missing);
    assert.deepEqual(
      missing(null),
      [1, 2, 3].map((n) => `no test is tagged @criterion-12-${n}`)
    );
    const record = run([
      spec("refuses", "passed", "@criterion-12-1"),
      spec("tells", "failed", "@criterion-12-2"),
      spec("other", "passed", "@criterion-12-11"),
    ]);
    assert.deepEqual(missing(record, ["@criterion-12-3"]), [null, "its test doesn't pass: tells", null]);
    assert.deepEqual(missing(run([spec("later", "skipped", "@criterion-12-1")]))[0], "its test doesn't pass: later (skipped)");
    assert.match(missing({ ...record, ran: false })[0] ?? "", /no test/);
    assert.deepEqual(criteriaNow([task({ id: "3" })], record, new Set()), [], "a task without any asks for nothing");
  });

  test("the command keeps them in order, and an edit replaces them", async () => {
    const home = makeRepo(baseTeam({ board: "tasks", tasks: { store: "files" } }));
    const as = { cwd: home, env: { A6G_HOME_DIR: home, A6G_TEAM: "fixture", A6G_ROLE: "planner", A6G_RUN: tmp("a6g-run-") } };
    await a6g(["task", "add", "Refund an order", "--kind", "chore", "--criterion", "over the total, it's refused", "--criterion", "it's logged"], as);
    assert.match((await a6g(["task", "show", "1"], as)).out, /1\. over the total, it's refused {2}\[@criterion-1-1\]\n {2}2\. it's logged/);
    await a6g(["task", "edit", "1", "--criterion", "the customer is told"], as);
    const shown = (await a6g(["task", "show", "1"], as)).out;
    assert.match(shown, /1\. the customer is told/);
    assert.match(shown, /edited criteria/);
    assert.doesNotMatch(shown, /2\. it's logged/);
    await a6g(["task", "edit", "1", "--criterion", "none"], as);
    assert.doesNotMatch((await a6g(["task", "show", "1"], as)).out, /done when/);
    assert.match(String(criteriaFrom(["", " "])), /say what must be true/);
    // A task made without them is stored as it always was.
    await a6g(["task", "add", "Plain", "--kind", "chore"], as);
    assert.ok(!("criteria" in (JSON.parse((await a6g(["task", "show", "2", "--json"], as)).out) as Task)));
  });

  test("tags are read in test files, not in comments or in the code", () => {
    const home = makeRepo(baseTeam(), {
      "src/total.test.ts": 'test("refuses @criterion-12-1", () => { expect(total([])).toBe(0); });\n// @criterion-12-2 later\n',
      "src/total.ts": 'export const tag = "@criterion-12-3";\n',
      "e2e/pay.spec.ts": 'import { test } from "@playwright/test";\ntest("pays", { tag: "@criterion-12-4" }, async () => {});\n',
      "e2e/pages/cart.ts": "export const open = () => {};\n",
      "e2e/own.spec.ts": 'import { test } from "./fixtures";\ntest("x", async () => {});\n',
      "tests/unit/a.test.ts": 'test("b", () => {});\n',
    });
    const { suite, elsewhere } = readTests(home);
    assert.deepEqual([...elsewhere], ["@criterion-12-1"], "the suite's own count once they've run");
    assert.deepEqual(suite.map((f) => f.path).sort(), ["e2e/own.spec.ts", "e2e/pages/cart.ts", "e2e/pay.spec.ts"]);
  });

  test("a tag counts only on a test that runs, asserts something and is committed", () => {
    const yes = "expect(total([1])).toBe(1);";
    const home = makeRepo(baseTeam(), {
      "src/a.test.ts": [
        `test.skip("a @criterion-1-1", () => { ${yes} });`,
        `it.todo("b @criterion-1-2");`,
        `test("c @criterion-1-3", () => {});`,
        `test("d @criterion-1-4", { skip: true }, () => { ${yes} });`,
        `test("e @criterion-1-5", { todo: "later" }, () => { ${yes} });`,
        `describe.skip("later", () => { test("f @criterion-1-6", () => { ${yes} }); });`,
        `xit("g @criterion-1-7", () => { ${yes} });`,
        `test("h @criterion-1-8", () => { total([1]); });`,
        `const tags = ["@criterion-1-9"];`,
        `test.fails("i @criterion-1-10", () => { ${yes} });`,
      ].join("\n"),
      "src/b.test.ts": [
        `const holds = (n: number) => { assert.equal(total([n]), n); };`,
        `test("a @criterion-2-1", () => { holds(1); });`,
        `describe("a total @criterion-2-2", () => { it("adds", async function () { ${yes} }); });`,
        `test.each([[1], [2]])("adds %i @criterion-2-3", (n) => { ${yes} });`,
        `test.only("b @criterion-2-4", () => { ${yes} });`,
        `it("c", () => { // @criterion-9-9\n ${yes} });`,
        `describe("d @criterion-2-5", () => { test.skip("x", () => { ${yes} }); });`,
      ].join("\n"),
      "tests/README.md": "- [ ] TODO: a test for @criterion-3-1\n",
      "tests/notes.txt": "@criterion-3-2\n",
      "tests/test_total.py":
        "# @criterion-4-1\ndef test_total():\n    assert total([1]) == 1\n\n# @criterion-4-2\n@pytest.mark.skip\ndef test_later():\n    assert False\n",
    });
    write(home, { "src/c.test.ts": `test("mine alone @criterion-5-1", () => { ${yes} });` });
    assert.deepEqual([...readTests(home).elsewhere].sort(), ["@criterion-2-1", "@criterion-2-2", "@criterion-2-3", "@criterion-2-4", "@criterion-4-1"]);
  });
});

describe("tests that assert nothing", () => {
  const hollow = (...texts: string[]) => hollowTests(texts.map((text, i) => ({ path: `e2e/${i}.spec.ts`, text }))).map((t) => `${t.line} ${t.title}`);
  test("found by reading the suite, whatever the title or a comment says", () => {
    assert.deepEqual(
      hollow(`import { test, expect } from "@playwright/test";
test("clicks (it should pay)", async ({ page }) => {
  await page.goto("/");
  // expect(page).toHaveURL("/paid")
  await page.getByText("expect( this )").click();
});
test("pays", { tag: ["@journey-1"] }, async ({ page }) => {
  await page.getByRole("button", { name: "it's paid" }).click();
  await expect(page.getByText("Paid")).toBeVisible();
});
test.describe("more", () => {
  test("says true", async () => { expect(true).toBe(true); });
  test("waits", async ({ page }) => { await page.waitForURL("**/paid"); });
  test("sleeps", async ({ page }) => { await page.waitForTimeout(500); });
  test.skip("not yet", async () => {});
});
test.beforeEach(async ({ page }) => { await page.goto("/"); });
`),
      ["2 clicks (it should pay)", "12 says true", "14 sleeps"]
    );
  });

  test("a helper that asserts counts, through as many as it takes, in whichever file it is", () => {
    const helpers = `import { expect, type Page } from "@playwright/test";
export async function paid(page: Page): Promise<void> {
  await seen(page, "Paid");
}
const seen = async (page: Page, text: string): Promise<void> => {
  await expect(page.getByText(text)).toBeVisible();
};
export class Cart {
  constructor(private page: Page) {}
  async open() { await this.page.goto("/cart"); }
  async holds(n: number) { await expect(this.page.getByRole("listitem")).toHaveCount(n); }
}
export const one = (page: Page) => expect(page).toHaveTitle("One");
`;
    const specs = `import { test as base } from "./fixtures";
import { Cart, one, paid } from "./helpers";
const test = base.extend<{ cart: Cart }>({ cart: async ({ page }, use) => { await use(new Cart(page)); } });
const memberTest = base.extend({});
test("pays", async ({ page }) => { await paid(page); });
test("fills", async ({ cart }) => { await cart.open(); await cart.holds(2); });
test("titled", ({ page }) => one(page));
test("named for it", async ({ page }) => { await expectNoViolations(page); });
memberTest("only opens", async ({ cart }) => { await cart.open(); });
test("elsewhere", checkout);
`;
    assert.deepEqual(hollow(helpers, specs), ["9 only opens"]);
  });
});

describe("page budgets", () => {
  test("weight is the heaviest view's, the answer the middle one's, and only a budget fails", () => {
    const runs = [
      { weightKb: 100, responseMs: 900 },
      { weightKb: 300, responseMs: 40 },
      { weightKb: 100, responseMs: 60 },
    ];
    assert.deepEqual(speedOf(runs, null), { weightKb: 300, responseMs: 60, over: [] });
    assert.deepEqual(speedOf(runs, { weightKb: 300, responseMs: 60 })?.over, []);
    assert.deepEqual(speedOf(runs, { weightKb: 200 })?.over, ["downloads 300 KB, over its budget of 200"]);
    assert.deepEqual(speedOf(runs, { responseMs: 50 })?.over, ["answers in 60 ms, over its budget of 50"]);
    assert.equal(speedOf([{}], { weightKb: 1 }), null, "a page that didn't load wasn't measured");
  });

  test("app.json sets them, and asks for Safari on a phone", () => {
    const app = (raw: Record<string, unknown>) => resolveApp({ kind: "web-app", level: "launch", ...raw });
    assert.deepEqual([app({}).app.budgets, app({}).app.phoneSafari], [null, false]);
    assert.deepEqual(app({ budgets: { weightKb: 900 }, phoneSafari: true }).problems, []);
    assert.deepEqual(app({ budgets: { weightKb: 900 } }).app.budgets, { weightKb: 900 });
    for (const [raw, said] of [
      [{ budgets: {} }, /weightKb .* or responseMs/],
      [{ budgets: { weightKb: 0 } }, /budgets\.weightKb/],
      [{ budgets: { weight: 5, responseMs: 1 } }, /budgets\.weight: not a setting/],
      [{ phoneSafari: "yes" }, /phoneSafari: true or false/],
    ] as const)
      assert.match(app(raw).problems.join("\n"), said);
  });

  test("over budget after a merge is one finding, closed by a run within it", async () => {
    const home = makeRepo(baseTeam({ board: "tasks", tasks: { store: "files" } }));
    const team = loadTeam(home);
    const store = await openTeamStore(team, tmp("a6g-run-"), home);
    const page = (over: string[]) => ({ home: { passed: !over.length, runs: [], speed: { weightKb: 900, responseMs: 1, over } } });
    const memory = {};
    const file = (over: string[]) => fileFailures(store, team, home, memory, { pages: page(over), before: {}, suite: null, at: "c".repeat(40) });
    assert.equal((await file(["downloads 900 KB, over its budget of 800"])).length, 1);
    assert.equal((await file(["downloads 901 KB, over its budget of 800"])).length, 0, "the same one again");
    assert.match((await store.tasks.all())[0]?.title ?? "", /Page home is over its budget/);
    await store.close();
  });
});

describe("with the repository's own Playwright", { timeout: 180_000 }, () => {
  const config = (projects: string) =>
    `import { defineConfig, devices } from "playwright/test";\nexport default defineConfig({ testDir: "e2e", use: { baseURL: process.env.PLAYWRIGHT_BASE_URL }, projects: [${projects}] });\n`;
  const CHROMIUM = '{ name: "chromium", use: { ...devices["Desktop Chrome"] } }';
  const PHONE = '{ name: "phone", use: { ...devices["iPhone 15"] } }';
  const teamWith = (projects: string, app: unknown, url = "http://127.0.0.1:1") => {
    const home = makeRepo(baseTeam({ board: "tasks", tasks: { store: "files" }, pages: { appUrl: url, list: [{ id: "home", path: "/" }] } }), {
      ".gitignore": "node_modules\n",
      ".a6g/harness.json": { e2e: { config: "playwright.config.mjs", timeoutMin: 3 } },
      "playwright.config.mjs": config(projects),
      "e2e/home.spec.mjs": `import { test, expect } from "playwright/test";
test("opens", { tag: ["@journey-1", "@criterion-2-1"] }, async ({ page }) => { await page.goto("/"); await expect(page.getByText("Home")).toBeVisible(); });
test("clicks about", async ({ page }) => { await page.goto("/"); });
`,
      ...(app ? { ".a6g/app.json": app } : {}),
    });
    write(home, { "node_modules/.keep": "" });
    for (const name of ["playwright", "playwright-core"]) symlinkSync(join(ROOT, "node_modules", name), join(home, "node_modules", name));
    const env = { A6G_HOME_DIR: home, A6G_TEAM: "fixture", A6G_ROLE: "planner", A6G_RUN: tmp("a6g-run-") };
    return { home, as: { cwd: home, env } };
  };
  const app = { kind: "web-app", level: "launch", phoneSafari: true };

  test("a project is Safari on a phone by the browser it resolves to, not by its name", async () => {
    const { home } = teamWith(
      `${CHROMIUM}, ${PHONE}, { name: "webkit", use: { browserName: "webkit" } }, { name: "iphone", use: { ...devices["Pixel 7"] } }`,
      null
    );
    const projects = await suiteProjects(home, "playwright.config.mjs");
    assert.ok(Array.isArray(projects), String(projects));
    assert.deepEqual(phoneSafari(projects), ["phone"]);
    assert.match(String(await suiteProjects(home, "none.config.mjs")), /none\.config/);
  });

  test("a6g harness check reports as it did without app.json, and holds what it asks for with one", async () => {
    const plain = teamWith(CHROMIUM, null);
    const said = await a6g(["harness", "check"], plain.as);
    assert.deepEqual([said.code, said.out.trim()], [0, "harness: .a6g/harness.json loads: 0 pages, the suite in playwright.config.mjs"]);

    const asked = teamWith(CHROMIUM, app);
    await a6g(["task", "add", "Go home", "--kind", "journey"], asked.as);
    await a6g(["task", "add", "Home", "--kind", "chore", "--criterion", "it says Home", "--criterion", "it loads offline"], asked.as);
    const held = await a6g(["harness", "check"], asked.as);
    assert.equal(held.code, 1, held.out);
    assert.match(held.out, /1 of 2 acceptance criteria have a test\n {2}none {2}#2\.2 it loads offline: no test is tagged @criterion-2-2/);
    assert.match(held.out, /FAIL {2}e2e\/home\.spec\.mjs:3 "clicks about" asserts nothing/);
    assert.match(held.out, /FAIL {2}\.a6g\/app\.json asks for Safari on a phone, and playwright\.config\.mjs has no project/);

    const good = teamWith(`${CHROMIUM}, ${PHONE}`, app);
    write(good.home, {
      "e2e/home.spec.mjs": 'import { test, expect } from "playwright/test";\ntest("x", async ({ page }) => { await expect(page).toHaveTitle(""); });\n',
    });
    const passes = await a6g(["harness", "check"], good.as);
    assert.deepEqual([passes.code, /Safari on a phone: phone/.test(passes.out)], [0, true], passes.out);
  });

  test("runs and page checks record what the checklist reads", { skip: noBrowser ?? false }, async () => {
    const server: Server = createServer((_request, response) => {
      response.writeHead(200, { "content-type": "text/html" });
      response.end(
        `<!doctype html><html lang="en"><meta name="viewport" content="width=device-width"><title>Home</title><main><h1>Home</h1></main><!--${"x".repeat(50 * 1024)}--></html>`
      );
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    after(() => server.close());
    const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const measured = teamWith(CHROMIUM, { ...app, budgets: { weightKb: 40 } }, url);
    const pages = await a6g(["pages", "run"], measured.as);
    assert.match(pages.out, /FAIL home[\s\S]*speed: downloads 5\d KB, over its budget of 40/);
    assert.match((await a6g(["pages", "status"], measured.as)).out, /checks:fail[\s\S]*downloads 5\d KB/);
    // Reported with no budget, and nothing at all without a checklist.
    const reported = teamWith(CHROMIUM, { kind: "web-app", level: "launch" }, url);
    assert.match((await a6g(["pages", "run"], reported.as)).out, /pass home[\s\S]*speed: 5\d KB, answered in \d+ ms/);
    const plain = teamWith(CHROMIUM, null, url);
    assert.doesNotMatch((await a6g(["pages", "run"], plain.as)).out, /speed/);

    await a6g(["task", "add", "Go home", "--kind", "journey"], measured.as);
    await a6g(["task", "add", "Home", "--kind", "chore", "--criterion", "it says Home"], measured.as);
    const ran = await a6g(["e2e", "run"], measured.as);
    assert.match(ran.out, /2 passed/, ran.out);
    const lines = async (): Promise<Record<string, { state: string; what: string }>> => {
      const { out } = await a6g(["ready", "--json"], measured.as);
      return Object.fromEntries((JSON.parse(out) as { lines: { id: string; state: string; what: string }[] }).lines.map((l) => [l.id, l]));
    };
    const now = await lines();
    assert.match(now["phone-safari"]?.what ?? "", /no project for it/);
    assert.match(now["asserts"]?.what ?? "", /1 asserts nothing: e2e\/home\.spec\.mjs:3 "clicks about"/);
    assert.match(now["weight"]?.what ?? "", /home downloads 5\d KB/);
    assert.match(now["criteria"]?.what ?? "", /no task says what must be true/, "a task that isn't done yet owes no test");
  });
});
