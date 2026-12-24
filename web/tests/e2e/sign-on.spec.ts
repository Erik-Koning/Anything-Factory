// A company's own sign-in, end to end in a browser, against an identity provider the tests run (OpenID Connect; SAML and
// the directory's finer points are in tests/integration/sign-on.test.ts): set up on the organisation's Sign-on page,
// found from the sign-in page by a work address, required of its people and never of the operator, and its directory
// signing someone out everywhere.
import { type Browser, expect, type Page, test } from "@playwright/test";
import { closeMongo } from "../../server/db.ts";
import { createOrganisation, moveTeam } from "../../server/organisations.ts";
import { proveDomain, signOnOf } from "../../server/sign-on.ts";
import { CLIENT, openidProvider, type Provider } from "../identity-provider.ts";
import {
  closeDatabases,
  databases,
  freshCode,
  keepWorld,
  mailsTo,
  newPage,
  readsOnAPhone,
  signInAsAdmin,
  signInByLink,
  signInWith,
  state,
} from "./helpers.ts";

// An authenticator's code is taken once, and there's a new one each half minute: a test that gives four waits for three.
test.describe.configure({ mode: "serial", timeout: 180_000 });

const ANN = "ann@acme.example";
const LEFT = "lee@acme.example";
let provider: Provider;
let putBack: () => Promise<void>;
let operator: Page;

test.beforeAll(async ({ browser }) => {
  provider = await openidProvider(Number(new URL(state().baseURL).port) + 1, { [ANN]: "Ann Acme", [LEFT]: "Lee Left", "boss@elsewhere.example": "Boss" });
  putBack = await keepWorld([ANN, LEFT]);
  await createOrganisation("acme", "Acme");
  await moveTeam("shop", "acme");
  ({ page: operator } = await newPage(browser));
  await signInAsAdmin(operator);
});
test.afterAll(async () => {
  await putBack();
  await provider.close();
  await closeMongo();
  await closeDatabases();
});

const code = () => freshCode(operator, state().admin.totpURI);
const said = (page: Page, words: string | RegExp) => expect(page.getByRole("status").filter({ hasText: words }).first()).toBeVisible();
// Someone new at the sign-in page, who goes through their organisation as `as`.
async function comeThrough(browser: Browser, email: string, ip: string, as = email): Promise<Page> {
  const { page } = await newPage(browser, { ip });
  await page.goto("/sign-in");
  await page.getByRole("group", { name: "Sign in with" }).getByText("Organisation", { exact: true }).click();
  const form = page.getByRole("group", { name: "Through your organisation" });
  await form.getByLabel("Email").fill(email);
  await form.getByRole("button", { name: "Go to its sign-in" }).click();
  await expect(page.getByRole("heading", { name: "Acme sign-in" })).toBeVisible();
  await page.getByRole("link", { name: as }).click();
  return page;
}

test("until an organisation has its own, the sign-in page is as it was", async ({ browser }) => {
  const { context, page } = await newPage(browser, { ip: "203.0.113.70" });
  await page.goto("/sign-in");
  await expect(page.getByRole("group", { name: "Sign in with" }).getByRole("radio")).toHaveCount(3);
  await context.close();
});

test("an organisation proves a domain and sets up its provider", async () => {
  await operator.goto("/organisation/acme/sign-on");
  const domains = operator.getByRole("region", { name: "Domains" });
  await domains.getByLabel("Add a domain").fill("acme.example");
  await domains.getByLabel("Code from your authenticator").fill(await code());
  await domains.getByRole("button", { name: "Add it" }).click();
  await said(operator, "acme.example is here");
  await expect(domains).toContainText("_anything-factory.acme.example");
  const check = domains.locator("form").filter({ has: operator.getByRole("button", { name: "Check acme.example" }) });
  await check.getByLabel("Code from your authenticator").fill(await code());
  await check.getByRole("button", { name: "Check acme.example" }).click();
  await expect(operator.getByRole("alert").filter({ hasText: "There's no such record" })).toBeVisible();
  // Its DNS is nobody's to change here: the record is found by the test's own lookup, checked the same way.
  const { token } = (await signOnOf("acme")).domains[0] ?? { token: "" };
  await expect(domains).toContainText(`anything-factory=${token}`);
  await proveDomain("acme", "acme.example", () => Promise.resolve([[`anything-factory=${token}`]]));
  await operator.reload();
  await expect(domains.getByText("proven", { exact: true })).toBeVisible();

  await operator.getByText("Set up with OpenID Connect").click();
  const form = operator.locator("form").filter({ has: operator.getByLabel("Client id") });
  await expect(form).toContainText(`${state().baseURL}/api/auth/sso/callback/org-acme`);
  await form.getByLabel("Issuer").fill(provider.issuer);
  await form.getByLabel("Client id").fill(CLIENT.id);
  await form.getByLabel("Client secret").fill(CLIENT.secret);
  await form.getByLabel("Code from your authenticator").fill(await code());
  const told = mailsTo(state().admin.email).length;
  await form.getByRole("button", { name: "Set it up" }).click();
  await said(operator, "Set up. Try it in another browser");
  // Acme has no admin of its own here, so whoever runs the installation is told; and the secret isn't kept in the clear.
  expect(mailsTo(state().admin.email).length).toBe(told + 1);
  expect(JSON.stringify(await (await databases()).accounts.collection("ssoProvider").find({}).toArray())).not.toContain(CLIENT.secret);
  const who = operator.getByRole("region", { name: "Who uses it" });
  await who.getByLabel(/joins Acme as/).selectOption("member");
  await who.getByLabel("Code from your authenticator").fill(await code());
  await who.getByRole("button", { name: "Save who uses it" }).click();
  await said(operator, "Saved.");
});

test("someone there comes in with their work address, on its teams at once; nobody of another domain does", async ({ browser }) => {
  const ann = await comeThrough(browser, ANN, "203.0.113.71");
  await expect(ann.getByRole("heading", { name: "Teams", exact: true })).toBeVisible();
  expect((await ann.context().request.get("/t/shop/board")).status()).toBe(200);
  expect((await ann.context().request.get("/t/blog")).status()).toBe(404);
  await ann.context().close();
  const boss = await comeThrough(browser, ANN, "203.0.113.72", "boss@elsewhere.example");
  await expect(boss.getByRole("alert").filter({ hasText: "isn't one of its own domains" })).toBeVisible();
  await boss.context().close();
});

test("required, a session begun another way only goes through it, and the operator signs in as ever", async ({ browser }) => {
  await operator.goto("/organisation/acme/sign-on");
  const who = operator.getByRole("region", { name: "Who uses it" });
  await who.getByLabel(/Everyone at acme\.example/).check();
  await who.getByLabel("Code from your authenticator").fill(await code());
  await who.getByRole("button", { name: "Save who uses it" }).click();
  await said(operator, "Everyone at acme.example signs in through Acme");
  const { page: ann } = await newPage(browser, { ip: "203.0.113.73" });
  await signInByLink(ann, ANN);
  await expect(ann.getByRole("heading", { name: "Sign in through Acme" })).toBeVisible();
  await ann.goto("/t/shop");
  await expect(ann.getByRole("heading", { name: "Sign in through Acme" })).toBeVisible();
  await readsOnAPhone(ann, "/sign-on");
  await ann.getByRole("button", { name: "Go to its sign-in" }).focus();
  await ann.keyboard.press("Enter");
  await ann.getByRole("link", { name: ANN }).click();
  await expect(ann.getByRole("heading", { name: "Teams", exact: true })).toBeVisible();
  await ann.context().close();
  const { page: again } = await newPage(browser);
  await signInAsAdmin(again);
  await again.context().close();
});

test("its directory signs someone out everywhere as it says they left, and they can't come back", async ({ browser }) => {
  await operator.goto("/organisation/acme/sign-on");
  const part = operator.getByRole("region", { name: "Its directory" });
  await part
    .getByRole("form", { name: "The directory's key" })
    .getByLabel("Code from your authenticator")
    .fill(await code());
  await part.getByRole("button", { name: "Turn it on" }).click();
  const key = (await part.getByRole("status").locator("code").textContent()) ?? "";
  expect(key).toMatch(/^a6gd_/);
  await operator.reload();
  await expect(operator.getByText(key)).toHaveCount(0);

  // As the directory calls, with no session, through the app's own route and proxy.
  const { context } = await newPage(browser, { ip: "203.0.113.80" });
  const headers = { authorization: `Bearer ${key}`, "content-type": "application/scim+json" };
  const made = await context.request.post("/api/auth/scim/v2/Users", {
    headers,
    data: {
      schemas: ["urn:ietf:params:scim:schemas:core:2.0:User"],
      userName: LEFT,
      displayName: "Lee Left",
      emails: [{ value: LEFT, primary: true }],
      active: true,
    },
  });
  expect(made.status(), await made.text()).toBe(201);
  const { id } = (await made.json()) as { id: string };
  const lee = await comeThrough(browser, LEFT, "203.0.113.74");
  await expect(lee.getByRole("heading", { name: "Teams", exact: true })).toBeVisible();
  const off = await context.request.patch(`/api/auth/scim/v2/Users/${id}`, {
    headers,
    data: { schemas: ["urn:ietf:params:scim:api:messages:2.0:PatchOp"], Operations: [{ op: "replace", path: "active", value: false }] },
  });
  expect(off.ok(), await off.text()).toBe(true);
  await lee.goto("/");
  await expect(lee).toHaveURL(/\/sign-in/);
  const again = await comeThrough(browser, LEFT, "203.0.113.75");
  await expect(again.getByRole("alert").filter({ hasText: "directory says you've left" })).toBeVisible();
  for (const page of [lee, again]) await page.context().close();
  await context.close();
  const { accounts } = await databases();
  expect(await accounts.collection("audit").countDocuments({ action: "person.banned", target: LEFT })).toBe(1);
});

test("the Sign-on page reads on a phone, in light and dark, and the sign-in page with its fourth way", async ({ browser }) => {
  await readsOnAPhone(operator, "/organisation/acme/sign-on");
  const { context, page } = await newPage(browser, { ip: "203.0.113.76" });
  await readsOnAPhone(page, "/sign-in");
  await signInWith(page, "Password");
  await context.close();
});
