// What the end-to-end tests share: the seeded world, the test database, sign-in links from the server's log, and
// signing in each way.
import { readFileSync } from "node:fs";
import { type APIResponse, type Browser, type BrowserContext, expect, type Page } from "@playwright/test";
import { type Db, MongoClient } from "mongodb";
import { DEFAULT_IP, ORIGIN_SECRET } from "../../playwright.config.ts";
import { totpCode } from "../../server/totp.ts";
import type { World } from "./seed.ts";

export interface State extends World {
  mongoUri: string;
  a6gDatabase: string;
  authDatabase: string;
  log: string;
  baseURL: string;
}
export const state = (): State => JSON.parse(readFileSync(process.env.E2E_STATE ?? "", "utf8")) as State;

let client: MongoClient | null = null;
export async function databases(): Promise<{ graph: Db; accounts: Db }> {
  client ??= await new MongoClient(state().mongoUri).connect();
  return { graph: client.db(state().a6gDatabase), accounts: client.db(state().authDatabase) };
}
export async function closeDatabases(): Promise<void> {
  await client?.close();
  client = null;
}

// The emails logged to `to` so far (MAIL_LOG), oldest first.
export function mailsTo(to: string): string[] {
  return readFileSync(state().log, "utf8")
    .split("\n")
    .flatMap((line) => {
      const match = /\[mail\] to=(\S+) subject=.* link=(\S+)$/.exec(line);
      return match && match[1] === to ? [match[2] ?? ""] : [];
    });
}
// The next link emailed to `to`, after the `seen` already there.
export async function nextLink(to: string, seen: number): Promise<string> {
  await expect.poll(() => mailsTo(to).length, { message: `an email to ${to}` }).toBeGreaterThan(seen);
  return mailsTo(to)[seen] ?? "";
}

// A browser of its own, coming from `ip` (as the CDN would say), optionally with a session already in it.
export async function newPage(
  browser: Browser,
  { ip = DEFAULT_IP, storageState }: { ip?: string; storageState?: Awaited<ReturnType<BrowserContext["storageState"]>> } = {}
): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({
    baseURL: state().baseURL,
    extraHTTPHeaders: { "x-a6g-viewer-ip": ip, "x-a6g-origin": ORIGIN_SECRET },
    ...(storageState ? { storageState } : {}),
  });
  return { context, page: await context.newPage() };
}

// The newest link emailed to `to` that `matches`, after `seen` emails.
export async function nextLinkLike(to: string, seen: number, matches: RegExp): Promise<string> {
  await expect
    .poll(
      () =>
        mailsTo(to)
          .slice(seen)
          .filter((link) => matches.test(link)).length,
      { message: `an email to ${to}` }
    )
    .toBeGreaterThan(0);
  return (
    mailsTo(to)
      .slice(seen)
      .filter((link) => matches.test(link))
      .at(-1) ?? ""
  );
}

// An authenticator's code, never the one used last (a code works once in its 30 seconds).
const lastCodes = new Map<string, string>();
export async function freshCode(page: Page, uri: string): Promise<string> {
  let code = totpCode(uri);
  while (code === lastCodes.get(uri)) {
    await page.waitForTimeout(1000);
    code = totpCode(uri);
  }
  lastCodes.set(uri, code);
  return code;
}

// Chooses a way in on the sign-in page's toggle. The page opens on the link by email.
export const signInWith = (page: Page, way: "Email link" | "Password" | "Passkey"): Promise<void> =>
  page.getByRole("group", { name: "Sign in with" }).getByText(way, { exact: true }).click();

// Signs in by a link: asks for one on the sign-in page and opens it.
export async function signInByLink(page: Page, email: string): Promise<void> {
  const seen = mailsTo(email).length;
  await page.goto("/sign-in");
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByRole("button", { name: "Email me a link" }).click();
  await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible();
  await page.goto(await nextLink(email, seen));
}

// Forgets the tries at a password and at an authenticator's code: each file signs the admin in afresh, often within a
// minute of the last, and the app counts five of each from one address (server/auth.ts), whoever makes them.
async function forgetTries(): Promise<void> {
  const own = await new MongoClient(state().mongoUri).connect();
  await own
    .db(state().authDatabase)
    .collection("rateLimit")
    .deleteMany({ key: /two-factor|sign-in\/email/ });
  await own.close();
}

let lastCode = "";
// An admin signs in with the password and then the authenticator's code (a fresh one each time), or a backup code.
// From an address they haven't confirmed, they land on the confirmation page instead of Teams (`confirm`).
export async function signInAsAdmin(page: Page, { backupCode, confirm = false }: { backupCode?: string; confirm?: boolean } = {}): Promise<void> {
  const { admin } = state();
  await forgetTries();
  await page.goto("/sign-in");
  await signInWith(page, "Password");
  const form = page.getByRole("group", { name: "With your password" });
  await form.getByLabel("Email").fill(admin.email);
  await form.getByLabel("Password").fill(admin.password);
  await form.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByRole("heading", { name: "Your authenticator's code" })).toBeVisible();
  if (backupCode) {
    await page.getByRole("group", { name: "The code is from" }).getByText("Backup code").click();
    await expect(page.getByRole("heading", { name: "A backup code" })).toBeVisible();
    await page.getByRole("textbox", { name: "Backup code" }).fill(backupCode);
  } else {
    let code = totpCode(admin.totpURI);
    while (code === lastCode) {
      await page.waitForTimeout(1000);
      code = totpCode(admin.totpURI);
    }
    lastCode = code;
    await page.getByLabel("6-digit code").fill(code);
  }
  await page.getByRole("button", { name: "Verify" }).click();
  if (confirm) await expect(page.getByRole("heading", { name: "Confirm it's you" })).toBeVisible();
  else await expect(page.getByRole("heading", { name: "Teams", exact: true })).toBeVisible();
}

// A server action's id, from a form on a page that has it: the same id answers wherever it's posted.
export async function actionIdOn(page: Page, path: string): Promise<string> {
  await page.goto(path);
  // The page's own forms, not the team's controls beside its name, which every team page has first.
  const name = await page.locator('main form:not(.team-head form) input[type="hidden"][name^="$ACTION_ID_"]').first().getAttribute("name");
  expect(name).toBeTruthy();
  return name ?? "";
}

// What the newest refusal of `action` in the audit log says: what a browser without scripts posting an in-place action
// was refused for (the action says it in a toast, not in the address). Written once the response has gone, so it's
// polled for.
export async function refusalOf(action: string): Promise<string> {
  const { accounts } = await databases();
  const [entry] = await accounts.collection("audit").find({ action, outcome: "refused" }).sort({ at: -1 }).limit(1).toArray();
  return String(entry?.detail ?? "");
}
// What a server action's redirect says went wrong (?error=…), or "" when it went to no error.
export const errorOf = (response: APIResponse): string => new URL(response.headers()["location"] ?? "/", state().baseURL).searchParams.get("error") ?? "";

// --- Organisations (organisations.spec.ts, isolation.spec.ts): set up for one file's tests, and gone after them. ------

// The task graphs' database as it is now, put back by calling what this returns, with `emails`' accounts gone and
// every collection the seeded world hasn't got emptied: the other tests' world has no organisations. The roles on teams
// and the linked Macs too, since a team put in an organisation takes them from whoever isn't in it.
export async function keepWorld(emails: string[]): Promise<() => Promise<void>> {
  const { graph, accounts } = await databases();
  const before = new Map<string, object[]>();
  for (const { name } of await graph.listCollections().toArray()) before.set(name, await graph.collection(name).find({}).toArray());
  const theirs = ["memberships", "machines"];
  const roles = new Map<string, object[]>();
  for (const name of theirs) roles.set(name, await accounts.collection(name).find({}).toArray());
  return async () => {
    for (const { name } of await graph.listCollections().toArray()) {
      await graph.collection(name).deleteMany({});
      const docs = before.get(name);
      if (docs?.length) await graph.collection(name).insertMany(docs);
    }
    await accounts.collection("user").deleteMany({ email: { $in: emails } });
    for (const { name } of await accounts.listCollections().toArray())
      if (["approvals", "sign_on", "sign_on_people", "ssoProvider", "trail_parts", "trail_seen", ...theirs].includes(name) || name.startsWith("scim"))
        await accounts.collection(name).deleteMany({});
    for (const [name, docs] of roles) if (docs.length) await accounts.collection(name).insertMany(docs);
    await accounts.collection("account").deleteMany({ providerId: /^org-/ });
  };
}

// Someone with an authenticator, no admin, whose sign-ins from `ip` are confirmed.
export interface Enrolled {
  id: string;
  email: string;
  password: string;
  totpURI: string;
}
export async function enrolled(email: string, name: string, ip = DEFAULT_IP): Promise<Enrolled> {
  const { createAdmin } = await import("../../server/bootstrap.ts");
  const { auth } = await import("../../server/auth.ts");
  const { rememberIp } = await import("../../server/known-ips.ts");
  const made = await createAdmin({ email, name });
  const { internalAdapter } = await auth().$context;
  const user = (await internalAdapter.findUserByEmail(email))?.user;
  if (!user) throw new Error(`no account for ${email}`);
  await internalAdapter.updateUser(user.id, { role: "user" });
  await rememberIp(user.id, ip, "confirmed by email");
  return { id: user.id, email, password: made.password, totpURI: made.totpURI };
}
export async function signInAs(page: Page, person: Enrolled): Promise<void> {
  await page.goto("/sign-in");
  await signInWith(page, "Password");
  const form = page.getByRole("group", { name: "With your password" });
  await form.getByLabel("Email").fill(person.email);
  await form.getByLabel("Password").fill(person.password);
  await form.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByRole("heading", { name: "Your authenticator's code" })).toBeVisible();
  await page.getByLabel("6-digit code").fill(await freshCode(page, person.totpURI));
  await page.getByRole("button", { name: "Verify" }).click();
  await expect(page.getByRole("heading", { name: "Teams", exact: true })).toBeVisible();
}

// A page as a phone shows it: nothing wider than the screen, in light and in dark, where the background is dark.
export async function readsOnAPhone(page: Page, path: string): Promise<void> {
  const size = page.viewportSize();
  await page.setViewportSize({ width: 390, height: 844 });
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    await page.goto(path);
    await expect(page.locator("main h1").first()).toBeVisible();
    // Every part of the page open, as someone working through it would have it.
    await page.evaluate(() => document.querySelectorAll("main details").forEach((d) => d.setAttribute("open", "")));
    expect(await page.evaluate(() => document.documentElement.scrollWidth), `${path} is no wider than a phone`).toBeLessThanOrEqual(390);
    const [r = 0, g = 0, b = 0] = await page.evaluate(() => (getComputedStyle(document.body).backgroundColor.match(/[\d.]+/g) ?? []).map(Number));
    expect((r + g + b) / 3 < 100, `${path} in ${colorScheme}`).toBe(colorScheme === "dark");
  }
  await page.emulateMedia({ colorScheme: "light" });
  if (size) await page.setViewportSize(size);
}
