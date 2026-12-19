// Setting a secret a team is blocked on, from Waiting on you and the task's page (components/secret-panel.tsx), in a
// world of its own beside the main story's: a team, Vault, whose lead is the operator's Mac with a key in its report,
// and work blocked on a key only the operator holds. The browser seals the value to that key; what's posted, the
// database and the audit log never hold the value, and what the server keeps opens with the Mac's private half. Then
// what the Mac says of it, and a Mac too old to take one. Everything it made is removed after.
import { randomBytes } from "node:crypto";
import { type BrowserContext, expect, type Page, test } from "@playwright/test";
import { actedControl } from "../../../lib/tasks/controls.ts";
import { newTask, nowIso, type Task } from "../../../lib/tasks/model.ts";
import { type MongoClientLike, storeOver } from "../../../lib/tasks/mongo.ts";
import { keyId, publicOf, type SealPrivateKey, shownKeyId, unseal } from "../../../lib/tasks/sealed.ts";
import { closeDatabases, databases, freshCode, newPage, signInAsAdmin, state } from "./helpers.ts";

test.describe.configure({ mode: "serial" });

const TEAM = "vault";
const MACHINE = "vault-mac";
const DESTINATION = "sst secret set StripeKey --stage production";
// A made-up secret, built here (the leak check refuses a real key's shape in a commit).
const VALUE = ["donor", "-", "pay", "-", "e2e", "-", "41c9", "07de", "b2f5"].join("");
const machineId = `m${randomBytes(12).toString("hex")}`;

let admin: { context: BrowserContext; page: Page };
let lead: SealPrivateKey;
let tasks: { first: Task; second: Task };

const vault = async () => {
  const { graph } = await databases();
  return storeOver({ db: () => graph, close: async () => {} } as unknown as MongoClientLike, {
    name: TEAM,
    tasks: { store: "mongo", database: state().a6gDatabase, lead: null },
  });
};

// Blocked on a key only the operator holds, raised to them with where it goes.
const blocked = async (title: string, destination: string): Promise<Task> =>
  (await vault()).tasks.create({
    ...newTask({ team: TEAM, title, kind: "feature", status: "approved", by: "planner" }),
    status: "blocked",
    ask: {
      reason: "Payments need the live Stripe key, which only you hold.",
      recommendation: "Approve: you set it, and a builder wires up the checkout",
      headline: `${title}?`,
      secret: destination,
      by: "planner",
      at: nowIso(),
    },
  });

test.beforeAll(async () => {
  const { graph, accounts } = await databases();
  // The Mac's key pair, made as WebCrypto makes one (the Mac makes its own with node:crypto: the same curve and form).
  const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const jwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
  lead = { kty: "EC", crv: "P-256", x: jwk.x ?? "", y: jwk.y ?? "", d: jwk.d ?? "" };
  const store = await vault();
  await store.publish({
    name: TEAM,
    title: "Vault",
    mode: "finish",
    approval: { mode: "operator", maxSize: "M", findings: "planner" },
    roles: ["planner", "builder"],
    branch: "main",
    factory: "0.8.35",
    publishedAt: nowIso(),
  });
  await store.report({ state: "active", planner: "running", members: {}, at: nowIso() });
  tasks = {
    first: await blocked("Add the payment key so donors can pay", DESTINATION),
    second: await blocked("Add the payment key for refunds", "gh secret set REFUNDS_KEY --env production"),
  };
  // The operator's Mac, linked to their account, reporting just now that it leads Vault, with its key.
  const operator = await accounts.collection("user").findOne({ email: state().admin.email });
  const now = new Date();
  await accounts.collection("machines").insertOne({
    _id: machineId as unknown as never,
    userId: String(operator?._id),
    name: MACHINE,
    linkedAt: now,
    linkedFrom: "192.0.2.10",
    tokenHash: randomBytes(32).toString("hex"),
    issuedAt: now,
    seen: true,
    previousHash: null,
    previousUntil: null,
    lastSeenAt: now,
    lastIp: "192.0.2.10",
    factory: "0.8.35",
    teams: [
      {
        name: TEAM,
        title: "Vault",
        part: "lead",
        store: "mongo",
        home: "~/code/vault",
        factory: "0.8.35",
        state: "active",
        planner: "running",
        members: {},
      },
    ],
    sealKey: publicOf(lead),
    at: now,
  });
});

test.afterAll(async () => {
  const { graph, accounts } = await databases();
  for (const name of ["tasks", "controls", "sealed"]) await graph.collection(name).deleteMany({ team: TEAM });
  await graph.collection("counters").deleteMany({ _id: { $regex: `^${TEAM}:` } as unknown as never });
  await graph.collection("teams").deleteOne({ _id: TEAM as unknown as never });
  await accounts.collection("machines").deleteOne({ _id: machineId as unknown as never });
  await admin?.context.close();
  await closeDatabases();
});

// Everything in both databases, as text.
async function everything(): Promise<string> {
  const { graph, accounts } = await databases();
  const out: unknown[] = [];
  for (const db of [graph, accounts]) for (const { name } of await db.listCollections().toArray()) out.push(await db.collection(name).find({}).toArray());
  return JSON.stringify(out);
}

test("the admin sets a blocked task's secret from Waiting on you: sealed in the browser, never posted, kept as ciphertext only", async ({ browser }) => {
  admin = await newPage(browser);
  const { page } = admin;
  await signInAsAdmin(page);
  // The code that signed in is spent: the one the form takes is the next.
  await freshCode(page, state().admin.totpURI);
  const posted: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST") posted.push(request.postData() ?? "");
  });
  await page.goto(`/t/${TEAM}/inbox`);
  const item = page.locator(`#task-${tasks.first.id}`);
  await expect(item.getByText(`Goes to: ${DESTINATION}, on ${MACHINE}`)).toBeVisible();
  const field = item.getByLabel("The secret", { exact: true });
  await expect(field).toHaveAttribute("type", "password");
  expect(await field.getAttribute("name"), "the field has no name, so no form carries it").toBeNull();
  // How it's kept, folded, with the key's id to compare at the Mac (a6g connect shows the same).
  const kept = item.locator("details.how-kept");
  await kept.locator("summary").click();
  await expect(kept).toContainText(`sealed in your browser to ${MACHINE}'s key, ${shownKeyId(await keyId(publicOf(lead)))}`);
  await expect(kept).toContainText("only that Mac can open it");
  const set = item.getByRole("button", { name: `Set the secret for #${tasks.first.id}` });
  // The solid only once there's a secret and a code to send.
  await expect(set).not.toHaveClass(/primary/);
  await field.fill(VALUE);
  await item.getByLabel("Code from your authenticator").fill(await freshCode(page, state().admin.totpURI));
  await expect(set).toHaveClass(/primary/);
  await set.click();
  await expect(page.getByText(`Set for #${tasks.first.id}, sealed to ${MACHINE}. It stores it within a minute, and the planner hears so.`)).toBeVisible();
  await expect(item.getByText(`Waiting for ${MACHINE}, which stores it within a minute.`)).toBeVisible();
  await expect(item.getByLabel("The secret", { exact: true })).toHaveCount(0);

  // What was posted carried the sealed secret and never the value.
  expect(posted.length).toBeGreaterThan(0);
  expect(posted.some((body) => body.includes("epk"))).toBe(true);
  for (const body of posted) expect(body).not.toContain(VALUE);
  // Nor is it anywhere in the databases, the audit log among them.
  expect(await everything()).not.toContain(VALUE);
  const { graph, accounts } = await databases();
  const sealed = await graph.collection("sealed").findOne({ team: TEAM, task: tasks.first.id });
  expect(sealed).toBeTruthy();
  // What the server keeps opens with the Mac's private half, bound as the page bound it: the browser's WebCrypto and
  // the Mac's agree.
  const opened = await unseal(lead, sealed?.["sealed"], {
    team: TEAM,
    task: tasks.first.id,
    destination: DESTINATION,
    at: String(sealed?.["at"]),
    kid: await keyId(publicOf(lead)),
  });
  expect(opened).toBe(VALUE);
  const [entry] = await accounts.collection("audit").find({ action: "secret.set", outcome: "ok" }).sort({ at: -1 }).limit(1).toArray();
  expect(String(entry?.["detail"])).toContain(`goes to ${DESTINATION}, sealed to ${MACHINE}'s key`);

  // The task's page says the same, once.
  await page.goto(`/t/${TEAM}/tasks/${tasks.first.id}`);
  await expect(page.getByText(`Waiting for ${MACHINE}, which stores it within a minute.`)).toBeVisible();
  await expect(page.getByText(`Goes to: ${DESTINATION}, on ${MACHINE}`)).toHaveCount(1);
});

test("what the Mac says of it shows where it was set: stored, or why not and set again", async () => {
  const { page } = admin;
  const store = await vault();
  const first = (await store.controls.all()).findLast((c) => c.kind === "secret" && c.secret?.task === tasks.first.id);
  expect(first).toBeTruthy();
  await store.controls.create(actedControl(TEAM, MACHINE, { of: first?.id ?? "", outcome: "done", said: `Stored on ${MACHINE} with ${DESTINATION}.` }));
  await page.goto(`/t/${TEAM}/tasks/${tasks.first.id}`);
  await expect(page.getByText(`Stored on ${MACHINE}.`)).toBeVisible();

  // The other one, set from the task's page, and refused by the store at the Mac.
  await page.goto(`/t/${TEAM}/tasks/${tasks.second.id}`);
  const form = page.getByRole("form", { name: `Set the secret #${tasks.second.id} waits on` });
  await form.getByLabel("The secret", { exact: true }).fill(VALUE);
  await form.getByLabel("Code from your authenticator").fill(await freshCode(page, state().admin.totpURI));
  await form.getByRole("button", { name: `Set the secret for #${tasks.second.id}` }).click();
  await expect(page.getByText(`Waiting for ${MACHINE}, which stores it within a minute.`)).toBeVisible();
  const second = (await store.controls.all()).findLast((c) => c.kind === "secret" && c.secret?.task === tasks.second.id);
  const said = `gh didn't store it (exit 1): HTTP 401: Bad credentials. Put that right at ${MACHINE}, then set it again from the inbox.`;
  await store.controls.create(actedControl(TEAM, MACHINE, { of: second?.id ?? "", outcome: "failed", said }));
  await page.reload();
  await expect(page.getByText(said)).toBeVisible();
  await expect(page.getByRole("button", { name: `Set the secret for #${tasks.second.id}` })).toHaveText("Set it again");
  expect(await everything()).not.toContain(VALUE);
});

test("a lead on a factory too old to take a secret says so, and what to run; nothing is offered to seal", async () => {
  const { page } = admin;
  const { accounts } = await databases();
  await accounts.collection("machines").updateOne({ _id: machineId as unknown as never }, { $set: { sealKey: null, factory: "0.8.34" } });
  await page.goto(`/t/${TEAM}/inbox`);
  const item = page.locator(`#task-${tasks.second.id}`);
  await expect(item.getByText(`${MACHINE} runs factory 0.8.34, which can't take a secret from here.`, { exact: false })).toBeVisible();
  await expect(item.getByText("a6g self-install", { exact: false })).toBeVisible();
  await expect(item.getByLabel("The secret", { exact: true })).toHaveCount(0);
});
