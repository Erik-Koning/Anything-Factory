// A picture of each page an admin sees, on a phone and on a desk, by day and by night: what docs/design.md asks to be
// looked at before a page ships. It also says which pages can be scrolled sideways, and which text is cut off without a
// sign of it or squeezed into a narrow column, so nobody has to find those by eye.
//
//   npm run looks                      every page, into test-results/looks
//   LOOKS=/new,/machines npm run looks   only these
//   LOOKS_DIR=<folder>                 somewhere else
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { type Browser, type BrowserContext, type BrowserContextOptions, expect, test } from "@playwright/test";
import { DEFAULT_IP, ORIGIN_SECRET } from "../../playwright.config.ts";
import type { MachineNeed } from "../../../lib/fleet.ts";
import { startControl, startingControl } from "../../../lib/tasks/controls.ts";
import { type MongoClientLike, storeOver } from "../../../lib/tasks/mongo.ts";
import type { StartAsk } from "../../../lib/tasks/start.ts";
import { closeDatabases, databases, newPage, signInAsAdmin, state } from "../e2e/helpers.ts";

const OUT = process.env.LOOKS_DIR ?? "test-results/looks";
const SIGNED_OUT = ["/sign-in", "/sign-up", "/forgot-password"];
const PAGES = [
  "/",
  "/inbox",
  "/approvals",
  "/new",
  "/machines",
  "/subscriptions",
  "/status",
  "/account",
  "/account/notifications",
  "/account/tokens",
  "/admin/people",
  "/admin/audit",
  "/organisation",
  "/t/shop",
  "/t/shop/inbox",
  "/t/shop/board",
  "/t/shop/graph",
  "/t/shop/requests",
  "/t/shop/proposals",
  "/t/shop/decided",
  "/t/shop/direction",
  "/t/shop/agreement",
  "/t/shop/spend",
  "/t/shop/settings",
  "/t/shop/map",
  "/t/shop/add",
  "/t/shop/tasks/2",
];
// These again, as <page>.macs.<size>.<light or dark>.png, once there's more to them: several Macs, each in another state,
// and projects being started on them.
const WITH_MACS = ["/", "/new", "/machines"];
// And these, as <page>.stuck.…, while the team's ready work starts nobody.
const WHEN_STUCK = ["/t/shop", "/t/shop/board"];
// A phone is one to the page too: a finger for a pointer, and nothing to hover with.
// (A picture of a whole long page still leaves out what shows only without a pointer, such as Discard… beside Answer: the
// page has it, the capture doesn't.)
const SIZES = {
  phone: { viewport: { width: 360, height: 780 }, isMobile: true, hasTouch: true, deviceScaleFactor: 1 },
  desk: { viewport: { width: 1280, height: 900 } },
} as const;
const only = process.env.LOOKS?.split(",").filter(Boolean);
const wanted = (path: string): boolean => !only || only.includes(path);

// Each page in one window: a picture of it, and by day what's wrong with how it fits.
async function look(
  browser: Browser,
  { size, device, scheme }: { size: string; device: BrowserContextOptions; scheme: "light" | "dark" },
  signedIn: Awaited<ReturnType<BrowserContext["storageState"]>>,
  wrong: string[],
  rounds: readonly (readonly [paths: readonly string[], signedIn: boolean, state?: string])[]
): Promise<void> {
  for (const [paths, person, world] of rounds) {
    const storageState = person ? signedIn : undefined;
    const context = await browser.newContext({
      ...device,
      baseURL: state().baseURL,
      extraHTTPHeaders: { "x-a6g-viewer-ip": DEFAULT_IP, "x-a6g-origin": ORIGIN_SECRET },
      colorScheme: scheme,
      reducedMotion: "reduce",
      ...(storageState ? { storageState } : {}),
    });
    context.setDefaultNavigationTimeout(60_000);
    const page = await context.newPage();
    for (const path of paths.filter(wanted)) {
      const response = await page.goto(path);
      await page.waitForLoadState("networkidle").catch(() => {});
      const name = `${path === "/" ? "teams" : path.slice(1).replaceAll("/", "-")}${world ? `.${world}` : ""}.${size}.${scheme}.png`;
      // A computer busy with other work takes its time; a page that can't be pictured is said, and the rest go on.
      await page
        .screenshot({ path: join(OUT, name), fullPage: true, timeout: 60_000 })
        .catch((error: Error) => wrong.push(`${path} on a ${size}, ${scheme}: no picture (${error.message.split("\n")[0]})`));
      if (!response?.ok()) wrong.push(`${path}: ${response?.status()}`);
      if (scheme === "dark") continue;
      const { sideways, cut, squeezed } = await page.evaluate(() => ({
        sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        // Text wider than its box, in a box that hides what doesn't fit and shows no "…".
        cut: [...document.querySelectorAll<HTMLElement>("main *")]
          .filter((el) => {
            const style = getComputedStyle(el);
            const hides = style.overflowX === "hidden" || style.overflowX === "clip";
            const own = [...el.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && n.textContent?.trim());
            // (What only a screen reader is for is a pixel wide, or clipped to nothing.)
            return own && !el.closest(".sr") && hides && style.textOverflow !== "ellipsis" && el.clientWidth > 1 && el.scrollWidth > el.clientWidth + 1;
          })
          .slice(0, 5)
          .map((el) => `${el.tagName.toLowerCase()}.${el.className}: ${el.textContent?.trim().slice(0, 40)}`),
        // Words in a column a word wide or less: three lines or more, none as wide as a short word needs.
        squeezed: [...document.querySelectorAll<HTMLElement>("main *")]
          .filter((el) => !el.closest(".sr, svg, pre, textarea"))
          .flatMap((el) => [...el.childNodes].filter((n) => n.nodeType === Node.TEXT_NODE && n.textContent?.trim()))
          .filter((text) => {
            const range = document.createRange();
            range.selectNodeContents(text);
            const lines = [...range.getClientRects()].filter((r) => r.width > 0);
            return lines.length > 2 && Math.max(...lines.map((r) => r.width)) < 56;
          })
          .slice(0, 5)
          .map((text) => text.textContent?.trim().slice(0, 40)),
      }));
      if (sideways > 0) wrong.push(`${path} on a ${size}: ${sideways}px wider than the window`);
      for (const text of cut) wrong.push(`${path} on a ${size}: cut off, ${text}`);
      for (const text of squeezed) wrong.push(`${path} on a ${size}: squeezed into a narrow column, ${text}`);
    }
    await context.close();
  }
}

// Four more Macs of the admin's: one that has all it needs; one a start would stop on, for two reasons; one that would see
// no ask; and one that hasn't been told it may start projects. And four starts: one under way, one waiting behind it, one
// stopped at the first look, and one stopped because someone asked for that.
async function moreMacs(): Promise<void> {
  const { graph, accounts } = await databases();
  const machines = accounts.collection<{ _id: string }>("machines");
  const attic = await machines.findOne({ name: "attic" });
  if (!attic) throw new Error("no attic");
  const now = new Date();
  const projects = {
    dir: "~/code",
    repos: ["blog-engine", "notes"],
    subscriptions: [
      { name: "work", percent: 41 },
      { name: "spare", percent: 100 },
    ],
    github: "octocat",
    reads: ["stop", "roles"],
  };
  const health = (needs: MachineNeed[]) => ({
    t3: { version: "0.1.9", range: ">=0.1.4 <0.2.0", down: null },
    claude: { version: "2.1.400", range: ">=2.1.300" },
    watchdog: { installed: true, lastRun: now.toISOString() },
    docker: [],
    doctor: null,
    needs,
  });
  const stop = (id: MachineNeed["id"], says: string): MachineNeed => ({ id, level: "stop", says });
  const mac = (n: number, name: string, fields: object) => ({
    ...attic,
    ...{ _id: `m${String(n).repeat(24)}`, name, tokenHash: `looks-${name}`, teams: [], factory: "0.10.0", at: now, lastSeenAt: now },
    ...{ projects, projectsKnown: true, health: health([]) },
    ...fields,
  });
  await machines.insertMany([
    mac(1, "studio-mini", {}),
    mac(2, "cellar", {
      health: health([stop("git", "git has no email address to commit with"), stop("subscription", "No subscription is open: work has used its week")]),
    }),
    mac(3, "shed", { health: health([stop("database", "It isn't connected to the task database, where a project keeps its tasks")]) }),
    mac(4, "loft", { projects: null }),
  ] as never[]);
  const start = async (team: string, ask: Pick<StartAsk, "title" | "goal" | "repo">, then: Omit<Parameters<typeof startingControl>[2], "of">[]) => {
    const { controls } = storeOver({ db: () => graph, close: async () => {} } as unknown as MongoClientLike, {
      name: team,
      tasks: { store: "mongo", database: state().a6gDatabase, lead: null },
    });
    const whole: StartAsk = { machine: `m${"1".repeat(24)}`, machineName: "studio-mini", technical: true, limits: null, use: [], ...ask };
    const { id } = await controls.create(startControl(team, "web:s1", whole));
    for (const said of then) await controls.create(startingControl(team, whole.machineName, { of: id, ...said }));
  };
  await start(
    "tide-tables",
    { title: "Tide tables", goal: "Tide times for every harbour, on a phone.", repo: { create: "tide-tables", publish: "private" } },
    [
      { step: "picked-up", problem: null },
      { step: "repository", problem: null },
      { step: "draft", problem: null, note: "Made octocat/tide-tables on GitHub (private), and pushed it." },
      { step: "setup", problem: null },
    ]
  );
  await start("seed-swaps", { title: "Seed swaps", goal: "Who has which seeds to swap, by town.", repo: { create: "seed-swaps" } }, []);
  await start("bird-counts", { title: "Bird counts", goal: "Counts from the garden, by week.", repo: { existing: "notes" } }, [
    { step: "picked-up", problem: null },
    {
      step: "failed",
      stoppedAt: "picked-up",
      problem: "2 things are in the way on studio-mini.",
      said: "T3 Code 0.1.9 is installed, but its server doesn't answer; git has no email address to commit with",
      fix: "a6g setup says what puts each right, and does what it can; the start then carries on. On studio-mini:",
      command: "a6g setup; a6g projects start bird-counts",
    },
  ]);
  await start("frost-dates", { title: "Frost dates", goal: "First and last frosts, by town.", repo: { create: "frost-dates" } }, [
    { step: "picked-up", problem: null },
    {
      step: "failed",
      stoppedAt: "setup",
      calledOff: true,
      problem:
        "Stopped, as asked, and nothing is registered. What it had made is still on studio-mini: the repository, ~/code/frost-dates, and the team's checkout, ~/code/frost-dates-a6g.",
      fix: "To carry on from where it stopped, on studio-mini:",
      command: "a6g projects start frost-dates",
    },
  ]);
}

// The shop's lead says that its approved task waits for the budget, which takes the most words.
async function standStill(): Promise<void> {
  const { graph } = await databases();
  const ago = (min: number): string => new Date(Date.now() - min * 60_000).toISOString();
  const stuck = {
    why: "#7 waits for the budget: $3.10 is left under the daily $40.00, the work under way needs about $9.00, and #7 (M, about $6.00) doesn't fit.",
    since: ago(47),
    do: "Raise it with a6g budget shop, or on the team's Settings page.",
  };
  await graph.collection<{ _id: string }>("teams").updateOne({ _id: "shop" }, { $set: { "status.stuck": stuck, "status.at": ago(1) } });
}

test("each page, looked at", async ({ browser }) => {
  mkdirSync(OUT, { recursive: true });
  const first = await newPage(browser);
  await signInAsAdmin(first.page);
  const signedIn = await first.context.storageState();
  await first.context.close();
  const wrong: string[] = [];
  // Phone and desk, day and night, side by side: each a browser window of its own.
  const windows = Object.entries(SIZES).flatMap(([size, device]) => (["light", "dark"] as const).map((scheme) => ({ size, device, scheme })));
  const all = (...rounds: Parameters<typeof look>[4]) => Promise.all(windows.map((one) => look(browser, one, signedIn, wrong, rounds)));
  await all([SIGNED_OUT, false], [PAGES, true]);
  if (WITH_MACS.some(wanted)) {
    await moreMacs();
    await closeDatabases();
    await all([WITH_MACS, true, "macs"]);
  }
  if (WHEN_STUCK.some(wanted)) {
    await standStill();
    await closeDatabases();
    await all([WHEN_STUCK, true, "stuck"]);
  }
  console.info(`pictures of ${state().baseURL} in ${OUT}`);
  expect(wrong).toEqual([]);
});
