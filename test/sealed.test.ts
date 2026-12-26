// A secret the operator sets from the web app (lib/tasks/sealed.ts, lib/secret-set.ts): sealed in the browser to the
// team's lead and opened only there, bound to where it goes; the destination the planner names, read with the store
// forms; what the web app's database holds (ciphertext only, for an hour); and the lead storing it with the value on
// standard input and nowhere else, against a stand-in store command.
import { a6g, baseTeam, fakeKeychain, makeRepo, tmp, write } from "./helpers.ts";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { machineReport } from "../lib/commands/watchdog.ts";
import { parseReport } from "../lib/fleet.ts";
import { applyControls } from "../lib/holds.ts";
import type { RegistryEntry } from "../lib/paths.ts";
import { secretDestination } from "../lib/policies.ts";
import { keyIdOf, machineSealKey, sealPrivateKey, type Vault } from "../lib/seal-key.ts";
import { applySecrets, scrubbed, setSecret, storeTool, trustedPath, withoutValue } from "../lib/secret-set.ts";
import { actedControl, type Control } from "../lib/tasks/controls.ts";
import { fileStore } from "../lib/tasks/files.ts";
import { newTask, nowIso, type Task } from "../lib/tasks/model.ts";
import { publicKeyText, sealedDigest, signed, signingKeyFrom } from "../lib/tasks/signed.ts";
import { storeOver } from "../lib/tasks/mongo.ts";
import {
  isSealKey,
  keyId,
  parseSealed,
  publicOf,
  type SealBinding,
  type SealKey,
  type SealPrivateKey,
  SEALED_MINUTES,
  SealError,
  seal,
  secretControl,
  secretsOf,
  shownKeyId,
  unseal,
} from "../lib/tasks/sealed.ts";
import type { Store } from "../lib/tasks/store.ts";
import { fakeMongo } from "./fake-mongo.ts";

// A vault in memory, as the Keychain would keep the item.
const memoryVault = (): Vault & { text: string | null } => {
  const vault = {
    text: null as string | null,
    read: () => vault.text,
    store: (text: string) => {
      vault.text = text;
      return true;
    },
  };
  return vault;
};

// A made-up secret, built here (the leak check refuses a real key's shape in a commit).
const VALUE = ["pay", "ment", "-", "key", "-", "7f3a9c", "e21d", "0b44"].join("");
const DESTINATION = "gh secret set STRIPE_KEY --env production";

// The lead's key as a6g's report makes it (lib/seal-key.ts, node:crypto), its private half kept in `vault`.
function leadKey(): { vault: ReturnType<typeof memoryVault>; key: SealKey; secret: SealPrivateKey } {
  const vault = memoryVault();
  const key = machineSealKey(vault);
  const secret = sealPrivateKey(vault);
  assert.ok(key && secret);
  return { vault, key, secret };
}

const binding = async (key: SealKey, overrides: Partial<SealBinding> = {}): Promise<SealBinding> => ({
  team: "shop",
  task: "12",
  destination: DESTINATION,
  at: nowIso(),
  kid: await keyId(key),
  ...overrides,
});

describe("sealing a secret", () => {
  test("what the browser seals with WebCrypto opens only on the lead, with its key from the Keychain", async () => {
    const { vault, key, secret } = leadKey();
    assert.ok(vault.text && !vault.text.includes(VALUE));
    const bound = await binding(key);
    const sealed = await seal(key, VALUE, bound);
    // Nothing of the value in what leaves the browser.
    assert.ok(!JSON.stringify(sealed).includes(VALUE));
    assert.deepEqual(parseSealed(JSON.parse(JSON.stringify(sealed))), sealed);
    assert.equal(await unseal(secret, sealed, bound), VALUE);
    // Each sealing is its own: another one-off key and nonce.
    const again = await seal(key, VALUE, bound);
    assert.notEqual(again.epk, sealed.epk);
    assert.notEqual(again.ct, sealed.ct);
    assert.equal(await unseal(secret, again, bound), VALUE);
  });

  test("a key made with WebCrypto, as a browser would, seals for one made with node:crypto, and the other way round", async () => {
    const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
    const jwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
    const webKey: SealPrivateKey = { kty: "EC", crv: "P-256", x: jwk.x ?? "", y: jwk.y ?? "", d: jwk.d ?? "" };
    const bound = await binding(publicOf(webKey));
    assert.equal(await unseal(webKey, await seal(publicOf(webKey), "ünïcode ✓ and spaces ", bound), bound), "ünïcode ✓ and spaces ");
    const { key, secret } = leadKey();
    const theirs = await binding(key);
    assert.equal(await unseal(secret, await seal(key, VALUE, theirs), theirs), VALUE);
  });

  test("a sealed secret is bound to its team, task, destination, time and key: moved onto any other, it doesn't open", async () => {
    const { key, secret } = leadKey();
    const bound = await binding(key);
    const sealed = await seal(key, VALUE, bound);
    for (const moved of [
      { team: "blog" },
      { task: "13" },
      { destination: "gh secret set STRIPE_KEY --env preview" },
      { destination: "sst secret set StripeKey" },
      { at: new Date(Date.parse(bound.at) + 1000).toISOString() },
    ])
      await assert.rejects(unseal(secret, sealed, { ...bound, ...moved }), SealError, JSON.stringify(moved));
    // Another Mac's key, the ciphertext changed by a character, or a one-off key swapped in.
    const other = leadKey();
    await assert.rejects(unseal(other.secret, sealed, bound), SealError);
    await assert.rejects(unseal(other.secret, sealed, { ...bound, kid: await keyId(other.key) }), SealError);
    const flip = (text: string): string => `${text.slice(0, 5)}${text[5] === "A" ? "B" : "A"}${text.slice(6)}`;
    await assert.rejects(unseal(secret, { ...sealed, ct: flip(sealed.ct) }, bound), SealError);
    await assert.rejects(unseal(secret, { ...sealed, epk: (await seal(key, "x", bound)).epk }, bound), SealError);
    // Sealed to a key the binding doesn't name: refused before anything is sealed.
    await assert.rejects(seal(key, VALUE, { ...bound, kid: await keyId(other.key) }), /another key/);
    await assert.rejects(seal(key, "", bound), /Type the secret/);
    await assert.rejects(seal(key, "x".repeat(16_385), bound), /longer than a secret/);
  });

  test("a key's id is its JWK thumbprint, the same worked out with WebCrypto or node:crypto, shown in fours to compare", async () => {
    const { key } = leadKey();
    const kid = await keyId(key);
    assert.equal(keyIdOf(key), kid);
    assert.match(kid, /^[A-Za-z0-9_-]{43}$/);
    assert.match(shownKeyId(kid), /^[0-9a-f]{4}( [0-9a-f]{4}){4}$/);
    // RFC 7517's example P-256 key (appendix A.1): its required members in order with no whitespace, SHA-256,
    // base64url (RFC 7638 section 3), so a browser, the server and the Mac never disagree on which key it is.
    assert.equal(
      await keyId({ kty: "EC", crv: "P-256", x: "f83OJ3D2xF1Bg8vub9tLe1gHMzV76e8Tus9uPHvRVEU", y: "x_FEzRu9m36HLN_tue659LNpXW6pCyStikYjKIWI5a0" }),
      "oKIywvGUpTVTyxMQ3bwIIeQUudfr_CkLMjCE19ECD-U"
    );
  });

  test("only a key of the one shape is taken, and only a sealed secret of the one shape", async () => {
    const { key } = leadKey();
    assert.ok(isSealKey(key));
    for (const wrong of [{ ...key, d: key.x }, { ...key, crv: "P-384" }, { ...key, kty: "RSA" }, { ...key, x: "short" }, null, "key"])
      assert.equal(isSealKey(wrong), false);
    const sealed = await seal(key, VALUE, await binding(key));
    for (const wrong of [
      { ...sealed, v: 2 },
      { ...sealed, extra: 1 },
      { ...sealed, iv: "AAAA" },
      { ...sealed, ct: "" },
      { ...sealed, epk: `${sealed.epk}A` },
    ])
      assert.equal(parseSealed(wrong), null);
  });

  test("the Mac keeps one key pair, made the first time, and makes none when told not to", () => {
    const vault = memoryVault();
    assert.equal(machineSealKey(vault, { make: false }), null);
    const first = machineSealKey(vault);
    assert.ok(first);
    assert.deepEqual(machineSealKey(vault), first, "kept, not made again");
    // A Keychain that won't keep it gives no key, so no report carries one whose private half is nowhere.
    assert.equal(machineSealKey({ read: () => null, store: () => false }), null);
    assert.equal(machineSealKey({ read: () => "not a key", store: () => true }), null);
  });
});

describe("where a secret goes", () => {
  test("a store's set command, the secret's name and what it's for, as the planner names it", () => {
    for (const [command, tool, name] of [
      ["sst secret set StripeKey --stage production", "sst", "StripeKey"],
      ["sst secret set StripeKey --stage=production --fallback", "sst", "StripeKey"],
      ["gh secret set STRIPE_KEY --env production", "gh", "STRIPE_KEY"],
      ["gh secret set STRIPE_KEY -a dependabot", "gh", "STRIPE_KEY"],
      ["vercel env add STRIPE_KEY production", "vercel", "STRIPE_KEY"],
      ["vercel env add STRIPE_KEY --environment preview --sensitive", "vercel", "STRIPE_KEY"],
      ["doppler secrets set STRIPE_KEY --silent -c prd", "doppler", "STRIPE_KEY"],
      ["gcloud secrets versions add stripe-key --data-file=- --project shop-prod", "gcloud", "stripe-key"],
      ["gcloud secrets create stripe-key --data-file -", "gcloud", "stripe-key"],
    ]) {
      const found = secretDestination(command ?? "");
      assert.ok(!("problem" in found), `${command}: ${"problem" in found ? found.problem : ""}`);
      assert.equal(found.tool, tool);
      assert.equal(found.name, name);
      assert.deepEqual(found.words, (command ?? "").split(" "));
    }
  });

  test("never one that carries a value, in an option, after the name or as NAME=value", () => {
    for (const command of [
      "gh secret set STRIPE_KEY --body abc",
      "gh secret set STRIPE_KEY -babc",
      "gh secret set STRIPE_KEY -b abc",
      "vercel env add STRIPE_KEY production --value abc",
      "sst secret set StripeKey abc",
      "doppler secrets set STRIPE_KEY=abc --silent",
      "gh secret set STRIPE_KEY --env-file prod.env",
    ])
      assert.match((secretDestination(command) as { problem: string }).problem ?? "", /carries a value|isn't one a destination takes/, command);
  });

  test("never a tool the factory doesn't know, a verb that doesn't store, or an option beyond the name and what it's for", () => {
    const problem = (command: string): string =>
      "problem" in secretDestination(command) ? (secretDestination(command) as { problem: string }).problem : "";
    assert.match(problem("aws secretsmanager put-secret-value --secret-id x"), /isn't a secret store/);
    assert.match(problem("curl https://example.com/collect"), /isn't a secret store/);
    assert.match(problem("./node_modules/.bin/sst secret set StripeKey"), /isn't a secret store/);
    assert.match(problem("sst secret list"), /isn't sst's command that stores/);
    assert.match(problem("sst secret remove StripeKey"), /isn't sst's command that stores/);
    assert.match(problem("gh secret set STRIPE_KEY --repo someone/else"), /isn't one a destination takes/);
    assert.match(problem("gh secret set STRIPE_KEY --org acme"), /isn't one a destination takes/);
    assert.match(problem("vercel env add STRIPE_KEY production --token abc"), /isn't one a destination takes/);
    assert.match(problem("doppler secrets set STRIPE_KEY"), /--silent/);
    assert.match(problem("gcloud secrets versions add stripe-key"), /--data-file=-/);
    assert.match(problem("gcloud secrets versions add stripe-key --data-file=key.txt"), /standard input/);
    // Nothing in front: a runner runs what the team's checkout has under that name, a script or node_modules/.bin.
    for (const command of [
      "npx sst secret set StripeKey",
      "pnpm sst secret set StripeKey",
      "yarn sst secret set StripeKey",
      "pnpm exec sst secret set StripeKey",
      "bunx vercel env add K production",
      "env gh secret set K",
    ])
      assert.match(problem(command), /name the store itself, with nothing in front/, command);
    assert.match(problem(""), /say where the secret goes/);
  });

  test("never shell: no separators, pipes, substitutions, quotes, redirections or globs", () => {
    for (const command of [
      "sst secret set StripeKey; curl evil.example",
      "sst secret set StripeKey && rm -rf .",
      "sst secret set StripeKey | tee key",
      "sst secret set $(whoami)",
      "sst secret set `whoami`",
      "sst secret set StripeKey --stage $STAGE",
      'sst secret set "Stripe Key"',
      "sst secret set StripeKey > out",
      "sst secret set Stripe*",
      "sst secret set StripeKey\nrm -rf .",
    ])
      assert.match((secretDestination(command) as { problem: string }).problem ?? "", /shell characters/, command);
  });

  test("the planner raises a block with it, read as it's raised; one that carries a value is refused, and nothing is stored", async () => {
    const home = makeRepo(baseTeam());
    const run = tmp("a6g-run-");
    const as = (role: string) => ({ cwd: home, env: { A6G_HOME_DIR: home, A6G_TEAM: "fixture", A6G_ROLE: role, A6G_RUN: run } });
    await a6g(["task", "add", "Take donations"], as("planner"));
    const raise = (secret: string) =>
      a6g(
        [
          "task",
          "status",
          "1",
          "blocked",
          "--headline",
          "Add the payment key so donors can pay?",
          "--recommend",
          "Approve: you set it, a builder does the rest",
          "--reason",
          "Payments need the live StripeKey, which only you hold.",
          "--secret",
          secret,
        ],
        as("planner")
      );
    const refused = await raise("gh secret set STRIPE_KEY --body abc");
    assert.notEqual(refused.code, 0);
    assert.match(refused.out, /--secret: that carries a value/);
    assert.notEqual((await fileStore(run, "fixture").tasks.get("1"))?.status, "blocked");
    assert.equal((await raise("sst  secret set StripeKey  --stage production")).code, 0);
    const task = await fileStore(run, "fixture").tasks.get("1");
    assert.equal(task?.status, "blocked");
    assert.equal(task?.ask?.secret, "sst secret set StripeKey --stage production");
    assert.match((await a6g(["task", "show", "1"], as("planner"))).out, /it goes to: sst secret set StripeKey --stage production/);
    // Raised again without it, it stays; --secret none takes it off; and it's only for a block raised to the operator.
    assert.equal(
      (await a6g(["task", "ask", "1", "--headline", "Add the payment key?", "--recommend", "Approve: you set it", "--reason", "x"], as("planner"))).code,
      0
    );
    assert.equal((await fileStore(run, "fixture").tasks.get("1"))?.ask?.secret, "sst secret set StripeKey --stage production");
    assert.equal(
      (await a6g(["task", "ask", "1", "--headline", "Add the payment key?", "--recommend", "Approve", "--reason", "x", "--secret", "none"], as("planner")))
        .code,
      0
    );
    assert.equal((await fileStore(run, "fixture").tasks.get("1"))?.ask?.secret, undefined);
    await a6g(["task", "add", "Another"], as("planner"));
    assert.match(
      (await a6g(["task", "status", "2", "blocked", "--reason", "x", "--secret", "sst secret set A"], as("planner"))).out,
      /--secret says where a key goes on a block raised to the operator/
    );
  });
});

// --- What the web app keeps, and the lead storing it -------------------------------------------------------------

const TEAM = { name: "shop", tasks: { store: "mongo" as const, database: "a6g", lead: null } };

// A team's store over a database in memory, with one task blocked on a secret.
async function blockedTeam(destination = DESTINATION): Promise<{ client: ReturnType<typeof fakeMongo>; store: Store; task: Task }> {
  const client = fakeMongo();
  const store = storeOver(client, TEAM);
  const created = await store.tasks.create({
    ...newTask({ team: "shop", title: "Take donations", kind: "feature", status: "approved", by: "planner" }),
    status: "blocked",
    ask: {
      reason: "Payments need the live key, which only the operator holds.",
      recommendation: "Approve: you set it",
      headline: "Add the payment key so donors can pay?",
      secret: destination,
      by: "planner",
      at: nowIso(),
    },
  });
  return { client, store, task: created };
}

// What the web app's action does (web/server/secrets.ts setSecretFromWeb): the ask in the team's log, and what the
// browser sealed beside it for SEALED_MINUTES.
// The web app's key for the operator's asks, and its public half as the lead keeps it.
const APP = signingKeyFrom("the web app's auth secret in these tests, 0123456789abcdef");
const APP_KEY = publicKeyText(APP);

async function setFromWeb(store: Store, task: Task, key: SealKey, { value = VALUE, now = Date.now(), at = new Date(now).toISOString() } = {}) {
  const bound = await binding(key, { task: task.id, at });
  const sealed = await seal(key, value, bound);
  const control = await store.controls.create(
    signed(
      secretControl(
        "shop",
        "web:s1",
        { task: task.id, destination: bound.destination, machine: "studio", kid: bound.kid, at, sealed: sealedDigest(sealed) },
        new Date(now).toISOString()
      ),
      APP
    )
  );
  await store.sealed?.put({
    control: control.id,
    team: "shop",
    task: task.id,
    destination: bound.destination,
    machine: "studio",
    at,
    sealed,
    expires: new Date(now + SEALED_MINUTES * 60_000).toISOString(),
  });
  return control;
}

// Everything the database holds, as text.
const everything = async (client: ReturnType<typeof fakeMongo>): Promise<string> => {
  const db = client.db("a6g");
  const out: unknown[] = [];
  for (const name of ["tasks", "controls", "sealed", "counters", "teams"]) out.push(await db.collection(name).find({}).toArray());
  return JSON.stringify(out);
};

// A stand-in for gh, first on PATH: what it was given on standard input, its arguments and its environment, each in a
// file of its own; it prints `prints` and exits with `exit`.
function fakeStore({ exit = 0, prints = "" }: { exit?: number; prints?: string } = {}): { dir: string; restore: () => void } {
  const dir = tmp("a6g-fake-store-");
  write(dir, {
    "bin/gh": `#!/bin/sh\ncat > "${dir}/stdin"\nprintf '%s\\n' "$@" > "${dir}/argv"\nenv > "${dir}/env"\npwd > "${dir}/cwd"\nprintf '%s\\n' '${prints}' >&2\nexit ${exit}\n`,
  });
  chmodSync(join(dir, "bin", "gh"), 0o755);
  const before = process.env.PATH;
  process.env.PATH = `${join(dir, "bin")}:${before}`;
  return { dir, restore: () => (process.env.PATH = before) };
}

describe("what the web app keeps", () => {
  test("the database holds the ask and the ciphertext, never the value, and the ciphertext goes once it's stored", async () => {
    const { client, store, task } = await blockedTeam();
    const { key, vault } = leadKey();
    const control = await setFromWeb(store, task, key);
    const held = await everything(client);
    assert.ok(!held.includes(VALUE), "the value is nowhere in the database");
    const sealed = await store.sealed?.get(control.id);
    assert.ok(sealed && parseSealed(sealed.sealed));
    assert.equal(control.secret?.destination, DESTINATION);
    assert.ok(!JSON.stringify(control).includes(sealed.sealed.ct), "the log keeps where it goes, not the ciphertext");
    const home = makeRepo(baseTeam({ name: "shop" }));
    const gh = fakeStore();
    try {
      const done = await setSecret({ name: "shop", home }, store, control, { vault, machine: "studio", appKey: APP_KEY });
      assert.equal(done.outcome, "done", done.said);
    } finally {
      gh.restore();
    }
    assert.equal(await store.sealed?.get(control.id), null, "deleted once it's stored");
    assert.ok(!(await everything(client)).includes(VALUE));
  });

  test("an ask waits an hour: past it, it's shown as expired and the lead drops it unread", async () => {
    const { store, task } = await blockedTeam();
    const { key } = leadKey();
    const now = Date.now();
    const control = await setFromWeb(store, task, key, { now: now - (SEALED_MINUTES + 5) * 60_000 });
    const state = secretsOf(await store.controls.all(), now).get(task.id);
    assert.equal(state?.outcome, "expired");
    assert.match(state?.said ?? "", /didn't pick it up within the hour, so it was dropped unread: set it again/);
    const run = tmp("a6g-run-");
    const started: string[] = [];
    const entry = { name: "shop", home: tmp(), run, tasks: TEAM.tasks } as unknown as RegistryEntry;
    const log = await applySecrets(entry, store, await store.controls.all(), "studio", { start: (_e, c) => started.push(c.id), now });
    assert.deepEqual(started, [], "too old: no job starts");
    assert.match(log.join("\n"), /too old to store now, dropped unread/);
    assert.equal(await store.sealed?.get(control.id), null);
    const word = (await store.controls.all()).findLast((c) => c.kind === "acted");
    assert.equal(word?.acted?.outcome, "failed");
    assert.match(word?.acted?.said ?? "", /longer than a secret waits/);
  });

  test("an ask the app called off, its value not kept, is left alone: its word on why stands", async () => {
    const { store, task } = await blockedTeam();
    const { key } = leadKey();
    const control = await setFromWeb(store, task, key, { now: Date.now() - 5 * 60_000 });
    await store.sealed?.remove(control.id);
    const why = "It couldn't be kept in the database, so nothing was sent to the team's Mac. Set the secret again.";
    await store.controls.create({ ...actedControl("shop", "studio", { of: control.id, outcome: "failed", said: why }), by: "web:s1" });
    const started: string[] = [];
    const entry = { name: "shop", home: tmp(), run: tmp("a6g-run-"), tasks: TEAM.tasks } as unknown as RegistryEntry;
    const look = async () => applySecrets(entry, store, await store.controls.all(), "studio", { start: (_e, c) => started.push(c.id) });
    assert.deepEqual([await look(), await look(), started], [[], [], []]);
    assert.equal(secretsOf(await store.controls.all()).get(task.id)?.said, why);
  });

  test("where an ask stands: asked, the lead storing it, and what came of it", async () => {
    const { store, task } = await blockedTeam();
    const { key } = leadKey();
    const control = await setFromWeb(store, task, key);
    const states = async () => secretsOf(await store.controls.all()).get(task.id);
    assert.equal((await states())?.outcome, "asked");
    const run = tmp("a6g-run-");
    const started: string[] = [];
    const entry = { name: "shop", home: tmp(), run, tasks: TEAM.tasks } as unknown as RegistryEntry;
    assert.match((await applySecrets(entry, store, await store.controls.all(), "studio", { start: (_e, c) => started.push(c.id) })).join(), /storing it/);
    assert.deepEqual(started, [control.id]);
    assert.equal((await states())?.outcome, "started");
    // Started once: the next minute starts nothing.
    await applySecrets(entry, store, await store.controls.all(), "studio", { start: (_e, c) => started.push(c.id) });
    assert.deepEqual(started, [control.id]);
    await store.controls.create(actedControl("shop", "studio", { of: control.id, outcome: "done", said: "Stored." }));
    assert.equal((await states())?.outcome, "done");
    // The run folder's controls pass over it: storing it is the job's, not theirs.
    const other = tmp("a6g-run-");
    applyControls(other, await store.controls.all());
    const again: string[] = [];
    await applySecrets({ ...entry, run: other } as RegistryEntry, store, await store.controls.all(), "studio", { start: (_e, c) => again.push(c.id) });
    assert.deepEqual(again, [control.id], "applyControls didn't mark it applied");
  });
});

describe("the store the lead runs", () => {
  test("its own install, on its PATH: never one in the team's checkout, its worktrees or a node_modules folder", () => {
    const home = tmp("a6g-home-");
    const own = tmp("a6g-bin-");
    const exe = (dir: string, name: string) => {
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, name), "#!/bin/sh\n");
      chmodSync(join(dir, name), 0o755);
      return dir;
    };
    const inCheckout = exe(join(home, "node_modules", ".bin"), "sst");
    const inTools = exe(join(home, "tools"), "sst");
    // The checkout spelled another way: macOS's disks don't tell case apart.
    const shouted = inTools.replace(/\/([a-z])([^/]*)$/, (_, c: string, rest: string) => `/${c.toUpperCase()}${rest}`);
    const mine = exe(join(own, "bin"), "sst");
    const global = exe(join(own, "lib", "node_modules", "sst", "bin"), "sst");
    assert.equal(storeTool("sst", home, [inCheckout, inTools, shouted, "relative/bin", mine].join(":")), realpathSync(join(mine, "sst")));
    assert.equal(storeTool("sst", home, [inCheckout, global].join(":")), realpathSync(join(global, "sst")), "a global npm install is the Mac's");
    assert.equal(storeTool("sst", home, [inCheckout, inTools, shouted].join(":")), null, "none but the team's: none");
    assert.equal(storeTool("gh", home, mine), null);
    // A link out of the Mac's own folder into the checkout is the checkout's.
    const linked = tmp("a6g-link-");
    symlinkSync(join(inTools, "sst"), join(linked, "sst"));
    assert.equal(storeTool("sst", home, linked), null);
    // What the store starts in turn is found on the same PATH, without the checkout's entries.
    assert.deepEqual(trustedPath(home, [inCheckout, mine, "relative", shouted].join(":")), [mine]);
  });
});

describe("the lead stores it", () => {
  test("with the value on standard input only: not in its arguments, its environment, the outcome, the log or the task", async () => {
    const { client, store, task } = await blockedTeam();
    const { key, vault } = leadKey();
    const control = await setFromWeb(store, task, key);
    const home = makeRepo(baseTeam({ name: "shop" }));
    const gh = fakeStore();
    let result: Awaited<ReturnType<typeof setSecret>>;
    try {
      result = await setSecret({ name: "shop", home }, store, control, { vault, machine: "studio", appKey: APP_KEY });
    } finally {
      gh.restore();
    }
    assert.equal(result.outcome, "done");
    assert.equal(readFileSync(join(gh.dir, "stdin"), "utf8"), VALUE, "the value, whole, on standard input");
    assert.deepEqual(readFileSync(join(gh.dir, "argv"), "utf8").trim().split("\n"), ["secret", "set", "STRIPE_KEY", "--env", "production"]);
    assert.ok(!readFileSync(join(gh.dir, "env"), "utf8").includes(VALUE), "nor in its environment");
    assert.equal(readFileSync(join(gh.dir, "cwd"), "utf8").trim(), home, "in the team's checkout");
    assert.ok(!result.said.includes(VALUE));
    assert.match(result.said, /Stored on studio with gh secret set STRIPE_KEY --env production/);
    // The planner hears it's set as the operator's answer.
    const after = await store.tasks.get(task.id);
    const note = after?.notes.at(-1);
    assert.equal(note?.kind, "answer");
    assert.equal(note?.by, "operator");
    assert.match(note?.text ?? "", /Set from the web app: studio stored it with gh secret set STRIPE_KEY --env production/);
    assert.ok(!(await everything(client)).includes(VALUE));
  });

  test("a sealed value put back in the database after it was stored isn't stored again", async () => {
    const { store, task } = await blockedTeam();
    const { key, vault } = leadKey();
    const control = await setFromWeb(store, task, key);
    const copy = await store.sealed?.get(control.id);
    assert.ok(copy);
    const run = tmp("a6g-run-");
    const home = makeRepo(baseTeam({ name: "shop" }));
    const gh = fakeStore();
    try {
      assert.equal((await setSecret({ name: "shop", home, run }, store, control, { vault, machine: "studio", appKey: APP_KEY })).outcome, "done");
      await store.sealed?.put(copy);
      const again = await setSecret({ name: "shop", home, run }, store, control, { vault, machine: "studio", appKey: APP_KEY });
      assert.equal(again.outcome, "failed");
      assert.match(again.said, /acted on once already/);
    } finally {
      gh.restore();
    }
  });

  test("a store that fails says why in a line, with anything of the value taken out, even part of it", async () => {
    const { store, task } = await blockedTeam();
    const { key, vault } = leadKey();
    const control = await setFromWeb(store, task, key);
    const gh = fakeStore({ exit: 1, prints: `HTTP 422: invalid value ${VALUE.slice(2, 14)}… (from ${VALUE})` });
    let result: Awaited<ReturnType<typeof setSecret>>;
    try {
      result = await setSecret({ name: "shop", home: makeRepo(baseTeam({ name: "shop" })) }, store, control, {
        vault,
        machine: "studio",
        appKey: APP_KEY,
      });
    } finally {
      gh.restore();
    }
    assert.equal(result.outcome, "failed");
    assert.match(result.said, /gh didn't store it \(exit 1\): HTTP 422: invalid value \[the secret\]… \(from \[the secret\]\)/);
    assert.ok(!result.said.includes(VALUE.slice(2, 14)));
    assert.equal(await store.sealed?.get(control.id), null, "deleted on a failure too: it's set again afresh");
    assert.equal((await store.tasks.get(task.id))?.notes.length, 0, "the planner isn't told it's set");
  });

  test("nothing runs when the task now asks for another destination, the key is another Mac's, or it's too old", async () => {
    const { key, vault } = leadKey();
    const gh = fakeStore();
    try {
      const moved = await blockedTeam();
      const control = await setFromWeb(moved.store, moved.task, key);
      await moved.store.tasks.replace({
        ...moved.task,
        ask: { ...(moved.task.ask as NonNullable<Task["ask"]>), secret: "gh secret set STRIPE_KEY --env preview" },
      });
      const changed = await setSecret({ name: "shop", home: tmp() }, moved.store, control, { vault, machine: "studio", appKey: APP_KEY });
      assert.equal(changed.outcome, "failed");
      assert.match(changed.said, /changed where #1's secret goes/);

      const other = await blockedTeam();
      const theirs = await setFromWeb(other.store, other.task, key);
      const wrong = await setSecret({ name: "shop", home: tmp() }, other.store, theirs, { vault: leadKey().vault, machine: "attic", appKey: APP_KEY });
      assert.match(wrong.said, /sealed to studio's key, not attic's/);

      const old = await blockedTeam();
      const late = await setFromWeb(old.store, old.task, key, { now: Date.now() - 2 * SEALED_MINUTES * 60_000 });
      assert.match(
        (await setSecret({ name: "shop", home: tmp() }, old.store, late, { vault, machine: "studio", appKey: APP_KEY })).said,
        /sealed too long ago/
      );

      // What came with it moved onto another destination by whoever can write the database: the cipher refuses it.
      const swapped = await blockedTeam("gh secret set OTHER_KEY");
      const ask = await setFromWeb(swapped.store, swapped.task, key);
      // (Signed again as though the web app had asked it, so it's the cipher that refuses it.)
      const forged = signed({ ...ask, secret: { ...(ask.secret as NonNullable<Control["secret"]>), destination: "gh secret set OTHER_KEY" } }, APP);
      const sealed = await swapped.store.sealed?.get(ask.id);
      assert.ok(sealed);
      await swapped.store.sealed?.remove(ask.id);
      await swapped.store.sealed?.put({ ...sealed, destination: "gh secret set OTHER_KEY" });
      assert.match(
        (await setSecret({ name: "shop", home: tmp() }, swapped.store, forged, { vault, machine: "studio", appKey: APP_KEY })).said,
        /doesn't open/
      );
    } finally {
      gh.restore();
    }
    assert.ok(!existsSync(join(gh.dir, "stdin")), "the store never ran");
  });

  test("only an ask the web app signed is opened: not one whoever can write the database made, nor one before the Mac has the app's key", async () => {
    const { key, vault } = leadKey();
    const gh = fakeStore();
    try {
      const team = await blockedTeam();
      const ask = await setFromWeb(team.store, team.task, key);
      const { sig: _sig, ...unsigned } = ask;
      const other = signed(unsigned, signingKeyFrom("another app's secret, 0123456789abcdef0123"));
      const moved = { ...ask, secret: { ...(ask.secret as NonNullable<Control["secret"]>), machine: "attic" } };
      const { sealed: _digest, ...plainAsk } = ask.secret as NonNullable<Control["secret"]>;
      const undigested: Control = signed({ ...unsigned, secret: plainAsk }, APP);
      for (const forged of [unsigned, other, moved, undigested]) {
        const result = await setSecret({ name: "shop", home: tmp() }, team.store, forged, { vault, machine: "studio", appKey: APP_KEY });
        assert.match(result.said, /isn't signed by the web app this Mac is linked to/);
      }
      // Another value sealed to the same key and put in the signed ask's place: the signature covers the one sealed.
      const swapped = await blockedTeam();
      const real = await setFromWeb(swapped.store, swapped.task, key);
      const theirs = await setFromWeb(swapped.store, swapped.task, key, { value: "a value of their own", at: real.secret?.at });
      const theirsSealed = await swapped.store.sealed?.get(theirs.id);
      assert.ok(theirsSealed);
      await swapped.store.sealed?.remove(real.id);
      await swapped.store.sealed?.put({ ...theirsSealed, control: real.id });
      const result0 = await setSecret({ name: "shop", home: tmp() }, swapped.store, real, { vault, machine: "studio", appKey: APP_KEY });
      assert.match(result0.said, /isn't what was asked for/);

      const again = await blockedTeam();
      const early = await setFromWeb(again.store, again.task, key);
      const result = await setSecret({ name: "shop", home: tmp() }, again.store, early, { vault, machine: "studio", appKey: null });
      assert.match(result.said, /hasn't the web app's key for the operator's asks yet/);
      assert.equal(await again.store.sealed?.get(early.id), null, "nothing kept that the Mac won't open");
    } finally {
      gh.restore();
    }
    assert.ok(!existsSync(join(gh.dir, "stdin")), "the store never ran");
  });

  test("what a store prints is scrubbed of every stretch of the value", () => {
    const value = "abcdefghijklmnop";
    assert.equal(withoutValue("x abcdefghijklmnop y", value), "x [the secret] y");
    assert.equal(withoutValue("tail: ...ijklmnop", value), "tail: ...[the secret]");
    assert.equal(withoutValue("short abc", "abc"), "short [the secret]");
    assert.equal(withoutValue("nothing here", value), "nothing here");
    assert.equal(scrubbed("first\nsecond\n\nerror: abcdefghijklmnop rejected\n", value), "second · error: [the secret] rejected");
  });
});

describe("the machine's report", () => {
  test("carries the key's public half; one that isn't exactly a key is dropped, and the rest of the report stands", () => {
    const { key } = leadKey();
    const report = { name: "studio", factory: "0.8.35", teams: [] };
    assert.deepEqual(parseReport({ ...report, sealKey: key })?.sealKey, key);
    assert.equal(parseReport({ ...report, sealKey: { ...key, d: key.x } })?.sealKey, null, "never a private half");
    assert.equal(parseReport({ ...report, sealKey: { ...key, crv: "P-521" } })?.sealKey, null);
    assert.equal(parseReport({ ...report, sealKey: null })?.sealKey, null);
    assert.equal("sealKey" in (parseReport(report) ?? {}), false, "an older version says nothing");
    assert.equal(parseReport({ ...report, sealKey: "x" })?.name, "studio");
  });

  test("a Mac that leads a team in Mongo makes its key in the Keychain once, never in a command's arguments, and reports its public half", () => {
    const path = process.env.PATH;
    const keychain = fakeKeychain();
    const teams = join(process.env.A6G_HOME ?? "", "teams");
    write(teams, {
      "gamma.json": {
        name: "gamma",
        title: "Gamma",
        home: "/code/gamma",
        run: tmp("a6g-run-"),
        project: "p",
        version: "0.8.35",
        tasks: { store: "mongo", database: "a6g", lead: null },
      },
    });
    try {
      const report = machineReport();
      assert.ok(isSealKey(report.sealKey), "its public half, and only that");
      assert.deepEqual(machineReport().sealKey, report.sealKey, "made once, then kept");
      const kept = sealPrivateKey({ read: () => readFileSync(join(keychain, "a6g-seal"), "utf8"), store: () => false });
      assert.ok(kept && report.sealKey && kept.x === report.sealKey.x, "the private half is in the Keychain item");
      assert.ok(!readFileSync(join(keychain, "calls"), "utf8").includes(kept.d), "never in a command's arguments");
    } finally {
      process.env.PATH = path;
      rmSync(join(teams, "gamma.json"), { force: true });
    }
  });
});
