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
import { newPage, signInAsAdmin, state } from "../e2e/helpers.ts";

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
  wrong: string[]
): Promise<void> {
  for (const [paths, storageState] of [
    [SIGNED_OUT, undefined],
    [PAGES, signedIn],
  ] as const) {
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
      const name = `${path === "/" ? "teams" : path.slice(1).replaceAll("/", "-")}.${size}.${scheme}.png`;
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

test("each page, looked at", async ({ browser }) => {
  mkdirSync(OUT, { recursive: true });
  const first = await newPage(browser);
  await signInAsAdmin(first.page);
  const signedIn = await first.context.storageState();
  await first.context.close();
  const wrong: string[] = [];
  // Phone and desk, day and night, side by side: each a browser window of its own.
  const windows = Object.entries(SIZES).flatMap(([size, device]) => (["light", "dark"] as const).map((scheme) => ({ size, device, scheme })));
  await Promise.all(windows.map((one) => look(browser, one, signedIn, wrong)));
  console.info(`pictures of ${state().baseURL} in ${OUT}`);
  expect(wrong).toEqual([]);
});
