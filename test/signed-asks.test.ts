// A machine that takes only signed asks (lib/signed-asks.ts, a6g connect app --signed): the store a team's asks are in
// takes writes from more than the web app, so from then on nothing there pauses a team, resumes it, changes its budget
// or its rules, starts or deletes one, but what the web app signed or this machine made. Until then it's all as it was.
import { a6g, baseTeam, bash, holds, makeRepo, tmp, tool } from "./helpers.ts";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, beforeEach, describe, test } from "node:test";
import { APP_FILE, takeSignedOnly } from "../lib/app.ts";
import { keepRules, rulesStale, sift, tellRefused, trusting } from "../lib/control-trust.ts";
import { keptOrganisation } from "../lib/organisation.ts";
import { A6G_HOME } from "../lib/paths.ts";
import { forgetTrusted, keepTrusted, trustMade, unprovenStart } from "../lib/signed-asks.ts";
import { DEFAULT_AGREEMENT } from "../lib/tasks/agreement.ts";
import {
  actionControl,
  agreementControl,
  budgetControl,
  type Control,
  holdOf,
  limitsOf,
  pauseControl,
  resumeControl,
  reviewControl,
  startControl,
  subscriptionsControl,
} from "../lib/tasks/controls.ts";
import { type ApprovalRules, claimRefusal, newTask, OPERATOR, type Score, type Task } from "../lib/tasks/model.ts";
import { storeOver } from "../lib/tasks/mongo.ts";
import { decide } from "../lib/tasks/decide.ts";
import { changed, newOrganisation, type Organisation } from "../lib/tasks/organisation.ts";
import {
  approvalProven,
  approvalProvenBy,
  documentProof,
  proven,
  provenBy,
  publicKeyText,
  signed,
  signedBy,
  signingKeyFrom,
} from "../lib/tasks/signed.ts";
import { type Store, update } from "../lib/tasks/store.ts";
import { fakeMongo } from "./fake-mongo.ts";

const APP = signingKeyFrom("the web app's auth secret in these tests, 0123456789abcdef");
const OTHER = signingKeyFrom("some other app's auth secret, 0123456789abcdef0123456789");
const now = (minutes = 0): string => new Date(Date.now() + minutes * 60_000).toISOString();
const limits = (daily: number) => ({ unit: "usd" as const, daily, weekly: null, total: null, autoResume: false, since: now() });

const link = (more: Record<string, unknown> = {}): void => {
  mkdirSync(A6G_HOME, { recursive: true });
  writeFileSync(
    APP_FILE,
    JSON.stringify({ url: "https://app.example", machine: { id: "m1", name: "studio" }, linkedAt: now(), controlKey: publicKeyText(APP), ...more })
  );
};
// A team this machine leads (or works for), and its asks as the web app, this machine and someone else with the
// database's credentials write them.
function team({ worker = false } = {}) {
  const run = tmp("a6g-signed-");
  mkdirSync(join(A6G_HOME, "teams"), { recursive: true });
  writeFileSync(join(A6G_HOME, "teams", "shop.json"), JSON.stringify({ name: "shop", home: run, run, worker }));
  const client = fakeMongo();
  const raw = storeOver(client, { name: "shop", tasks: { store: "mongo", database: "a6g", lead: null } });
  const store = trusting(raw, run, "shop");
  const docs = client.db("a6g");
  // What the watchdog does with them at each run.
  const watch = async (): Promise<{ kept: string[]; lines: string[] }> => {
    const at = now();
    const rules = await keepRules(store, run);
    const { kept, refused, gone } = (await store.sifted?.()) ?? { kept: [], refused: [], gone: [] };
    const lines = await tellRefused(run, "shop", store, refused, gone);
    const said = keepTrusted("shop", run, kept, await store.tasks.all(), at);
    return { kept: kept.map((c) => c.id), lines: [...(rules ? [rules] : []), ...lines, ...(said ? [said] : [])] };
  };
  const web = (control: Omit<Control, "id" | "version">) => raw.controls.create(proven(signed(control, APP), APP));
  return { run, raw, store, watch, web, docs };
}
beforeEach(() => {
  takeSignedOnly(false);
  link();
});
after(() => {
  takeSignedOnly(false);
  rmSync(APP_FILE, { force: true });
});

test("a proof covers the whole ask but what the store gives it, and reads the same from either store", () => {
  const ask = proven(pauseControl([], "shop", { scope: "now", by: "web:s1", note: "stop" }), APP);
  const key = publicKeyText(APP);
  assert.ok(provenBy({ ...ask, id: "k9", version: 4 } as Control, key));
  assert.ok(provenBy(JSON.parse(JSON.stringify({ ...ask, until: undefined, limits: null })) as Control, key));
  for (const change of [{ scope: "journeys" }, { by: "web:s2" }, { team: "blog" }, { note: "" }, { at: now(1) }, { kind: "resume" }, { tasks: ["3"] }])
    assert.ok(!provenBy({ ...ask, ...change } as Control, key), JSON.stringify(change));
  assert.ok(!provenBy(ask, publicKeyText(OTHER)));
  const { proof: _proof, ...unsigned } = ask;
  assert.ok(!provenBy(unsigned, key));
  assert.ok(!provenBy(ask, null));
  // The few that always carried a signature carry it still, as it was: an older factory reads that one alone.
  const allow = signed(actionControl("shop", "web:s1", "allow", "why", now(), { task: "1", branch: "b", sha: "abc1234", why: "why" }), APP);
  assert.ok(signedBy(proven(allow, APP), key));
});

test("until the operator asks for it, unsigned asks are taken as ever, and nothing is kept of them", async () => {
  const { run, raw, store, watch } = team();
  await raw.controls.create(pauseControl([], "shop", { scope: "now", by: "web:s1", note: "" }));
  assert.deepEqual(await watch(), { kept: ["k1"], lines: [] });
  assert.equal(holdOf(await store.controls.all())?.scope, "now");
  assert.ok(!existsSync(join(run, "controls-trusted.jsonl")));
  assert.equal(unprovenStart(startControl("two", "web:s1", null) as Control), null);
});

describe("once it takes only signed asks", () => {
  test("those there already stand; the web app's and this machine's own are acted on, and no other of any kind", async () => {
    const { raw, store, watch, web } = team();
    await raw.controls.create(budgetControl("shop", "web:s1", limits(40)));
    takeSignedOnly(true);
    assert.match((await watch()).lines.join(), /takes only signed asks from now on; the 1 there already is taken as it stands/);
    assert.equal(limitsOf(await store.controls.all())?.daily, 40);

    await web(pauseControl([], "shop", { scope: "now", by: "web:s1", note: "" }));
    assert.equal(holdOf(await store.controls.all())?.scope, "now", "the web app's");
    await store.controls.create(resumeControl("shop", OPERATOR, ""));
    assert.equal(holdOf(await store.controls.all()), null, "this machine's own");
    assert.deepEqual((await watch()).lines, []);

    const forged = [
      pauseControl([], "shop", { scope: "now", by: "web:s1", note: "" }),
      pauseControl([], "shop", { scope: "now", by: "budget", note: "" }),
      resumeControl("shop", OPERATOR, ""),
      budgetControl("shop", OPERATOR, limits(9000)),
      agreementControl("shop", "web:s1", { ...DEFAULT_AGREEMENT, level: 5 as never }),
      subscriptionsControl("shop", "web:s1", { role: "*", use: ["mine"] } as never),
      reviewControl("shop", "web:s1", { decision: "d1", verdict: "agreed", note: "" } as never),
      ...(["wake", "restart", "upgrade", "interrupt", "unregister", "rotate"] as const).map((action) => actionControl("shop", "web:s1", action as never)),
      proven(resumeControl("shop", "web:s1", ""), OTHER),
    ];
    const ids: string[] = [];
    for (const ask of forged) ids.push((await raw.controls.create(ask)).id);
    const { kept, lines } = await watch();
    for (const id of ids) assert.ok(!kept.includes(id), `${id} was acted on`);
    assert.equal(lines.length, ids.length);
    assert.match(
      lines[0] ?? "",
      /didn't act on k4 \(pause, asked by web:s1\): it isn't signed by the web app this Mac is linked to, and wasn't asked on this Mac/
    );
    const seen = await store.controls.all();
    assert.equal(holdOf(seen), null);
    assert.equal(limitsOf(seen)?.daily, 40);
    // Said once; and the site hears of those it waits on.
    assert.deepEqual((await watch()).lines, []);
    assert.ok(seen.some((c) => c.kind === "acted" && /isn't signed/.test(c.acted?.said ?? "")));
  });

  test("a signed one changed, copied under another number, or kept back and put in later isn't acted on", async () => {
    const { raw, store, watch, web } = team();
    takeSignedOnly(true);
    await watch();
    const pause = await web(pauseControl([], "shop", { scope: "now", by: "web:s1", note: "" }));
    await web(resumeControl("shop", "web:s1", ""));
    await watch();
    const { id: _id, version: _version, ...copy } = pause;
    await raw.controls.create(copy);
    assert.match((await watch()).lines.join(), /it's a copy of k1/);
    assert.equal(holdOf(await store.controls.all()), null);
    // One the web app signed an hour ago, which someone kept back.
    await web(pauseControl([], "shop", { scope: "now", by: "web:s1" }, now(-60)));
    assert.match((await watch()).lines.join(), /asked before one that reached here ahead of it/);
    // One it had acted on, changed in the database since.
    const kept = await raw.controls.get("k2");
    assert.ok(kept);
    await raw.controls.replace({ ...kept, note: "and delete everything" });
    assert.match((await watch()).lines.join(), /it isn't what it was when it was asked/);
  });

  test("one ask with a date to come stops none that follow it, and moves nobody's rule", async () => {
    const { raw, store, watch, web } = team();
    takeSignedOnly(true);
    await watch();
    await raw.controls.create(resumeControl("shop", "web:s1", "", "2099-01-01T00:00:00.000Z"));
    const pause = await web(pauseControl([], "shop", { scope: "now", by: "web:s1", note: "" }));
    const { kept, lines } = await watch();
    assert.deepEqual(kept, [pause.id]);
    assert.doesNotMatch(lines.join(), new RegExp(`${pause.id} `));
    assert.equal(holdOf(await store.controls.all())?.scope, "now");

    // Each half by itself: one that isn't taken moves nothing, and one that is, from a fast clock, no further than now.
    const trust = { key: publicKeyText(APP), known: { hashes: new Map(), proofs: new Map(), asks: [], looked: null }, approvals: null };
    const ask = (id: string, at: string, mine: boolean) => {
      const made = resumeControl("shop", "web:s1", "", at);
      return { ...(mine ? proven(made, APP) : made), id, version: 1 };
    };
    const ids = (...asks: Control[]) => sift(asks, null, {}, trust).kept.map((c) => c.id);
    assert.deepEqual(ids(ask("k1", now(), false), ask("k2", now(-20), true)), ["k2"]);
    assert.deepEqual(ids(ask("k1", "2099-01-01T00:00:00.000Z", true), ask("k2", now(), true)), ["k1", "k2"]);
  });

  test("a pause or a budget taken out of the store holds all the same, and it's said once", async () => {
    const { raw, store, watch, web, docs } = team();
    takeSignedOnly(true);
    await watch();
    await web(budgetControl("shop", "web:s1", limits(40)));
    const pause = await web(pauseControl([], "shop", { scope: "now", by: "web:s1", note: "" }));
    const wake = await web(actionControl("shop", "web:s1", "wake", ""));
    await watch();
    await docs.collection("controls").deleteMany({ team: "shop" });
    assert.deepEqual(await raw.controls.all(), []);
    const seen = await store.controls.all();
    assert.equal(holdOf(seen)?.scope, "now");
    assert.equal(limitsOf(seen)?.daily, 40);
    assert.ok(!seen.some((c) => c.id === wake.id), "what's done once isn't done again");
    assert.match((await watch()).lines.join("\n"), new RegExp(`${pause.id} \\(pause, asked by web:s1\\) has gone from the task graph.*still holds to it`));
    assert.deepEqual((await watch()).lines, []);
    // The next ask is numbered on from there, and ends it as ever.
    await web(resumeControl("shop", "web:s1", ""));
    assert.equal(holdOf(await store.controls.all()), null);
  });

  test("a signed ask held back and put in when nothing came after it isn't acted on; a pause is, whatever the clocks say", async () => {
    const { store, watch, web } = team();
    takeSignedOnly(true);
    await web(pauseControl([], "shop", { scope: "now", by: "web:s1", note: "" }, now(-45 * 24 * 60)));
    await watch();
    assert.equal(holdOf(await store.controls.all())?.scope, "now");
    const late = await web(resumeControl("shop", "web:s1", "", now(-30 * 24 * 60)));
    assert.match(
      (await watch()).lines.join(),
      new RegExp(`${late.id} .*wasn't there when this Mac looked after that: someone kept it back, or a clock is wrong`)
    );
    assert.equal(holdOf(await store.controls.all())?.scope, "now", "still paused");
    const other = team();
    await other.watch();
    await other.watch();
    await other.web(pauseControl([], "shop", { scope: "now", by: "web:s1", note: "" }, now(-60)));
    assert.equal(holdOf(await other.store.controls.all())?.scope, "now");
  });

  test("a command given another run folder is held to the team's own all the same", async () => {
    const { raw, store, watch } = team();
    takeSignedOnly(true);
    await watch();
    await raw.controls.create(pauseControl([], "shop", { scope: "now", by: "web:s1", note: "" }));
    for (const one of [store, trusting(raw, tmp("a6g-elsewhere-"), "shop")]) assert.deepEqual(await one.controls.all(), []);
  });

  test("a start is picked up only when it's signed", () => {
    takeSignedOnly(true);
    const ask = startControl("two", "web:s1", null);
    assert.match(unprovenStart(ask as Control) ?? "", /isn't signed by the web app/);
    assert.equal(unprovenStart(proven(ask, APP) as Control), null);
    link({ controlKey: undefined });
    assert.match(unprovenStart(proven(ask, APP) as Control) ?? "", /has no key of the web app's yet/);
  });

  test("what setting a team up writes for its ask is this machine's own, whenever the watchdog first looks", async () => {
    const { run, raw, store, watch } = team();
    takeSignedOnly(true);
    await watch();
    trustMade(run, await raw.controls.create(pauseControl([], "shop", { scope: "now", by: "web:s1", note: "waits for you" })));
    assert.equal(holdOf(await store.controls.all())?.scope, "now");
  });

  test("on a Mac that works for a team led elsewhere, asks are taken as ever, and one made there says where to ask", async () => {
    const { raw, store } = team({ worker: true });
    takeSignedOnly(true);
    await raw.controls.create(pauseControl([], "shop", { scope: "now", by: "web:s1", note: "" }));
    assert.equal(holdOf(await store.controls.all())?.scope, "now");
    await store.controls.create(resumeControl("shop", OPERATOR, ""));
    await raw.publish({ name: "shop" } as never);
    await raw.report({ state: "active", planner: null, members: {}, signedOnly: true, at: now() });
    await assert.rejects(store.controls.create(resumeControl("shop", OPERATOR, "")), /this team's lead takes only signed asks: ask on the web app/);
  });

  test("ended, unsigned asks are taken again; asked for anew, what's there then stands", async () => {
    const { run, raw, watch } = team();
    takeSignedOnly(true);
    await watch();
    takeSignedOnly(false);
    await raw.controls.create(pauseControl([], "shop", { scope: "now", by: "web:s1", note: "" }));
    assert.deepEqual((await watch()).kept, ["k1"]);
    assert.ok(!existsSync(join(run, "controls-trusted.jsonl")));
    takeSignedOnly(true);
    assert.match((await watch()).lines.join(), /the 1 there already/);
  });
});

// An approval, and the organisation's own document, are in the same database.
describe("once it takes only signed asks, an approval", () => {
  const SCORE: Score = {
    pain: 1,
    reach: 1,
    revenue: 1,
    wow: 1,
    distribution: 1,
    leverage: 1,
    urgency: 1,
    risk: 1,
    confidence: "asks",
    size: "S",
    why: "w",
  };
  const RULES = { mode: "full", maxSize: "M", findings: "planner" } as ApprovalRules;
  const propose = (store: Store, more: Partial<Task> = {}) =>
    store.tasks.create(
      newTask({ team: "shop", title: "Orders list", body: "As CSV", kind: "feature", status: "proposed", by: "planner", score: SCORE, ...more })
    );
  const free = async (store: Store, id: string): Promise<string | null> => {
    const all = await store.tasks.all();
    return claimRefusal(all.find((t) => t.id === id) as Task, "builder", all);
  };
  const approval = (by: string) => ({ by, at: now(), note: "" });

  test("stands when it was there at the first look, given on this Mac, or signed by the site; and by nobody else's word", async () => {
    const { raw, store, watch } = team();
    const before = await propose(raw, { status: "approved", approval: approval(OPERATOR) });
    takeSignedOnly(true);
    assert.equal(await free(store, before.id), null, "until this Mac has looked");
    await watch();
    assert.equal(await free(store, before.id), null, "taken as it stands");

    const here = await propose(store);
    await decide(store, here.id, "approve", { who: "approver", approval: RULES });
    assert.equal(await free(store, here.id), null, "the approver's, on this Mac");
    const site = await propose(raw);
    await raw.tasks.replace(approvalProven({ ...((await raw.tasks.get(site.id)) as Task), status: "approved", approval: approval(OPERATOR) }, APP));
    assert.equal(await free(store, site.id), null, "the web app's");

    for (const by of [OPERATOR, "approver", "planner"]) {
      const forged = await propose(raw, { status: "approved", approval: approval(by) });
      assert.match(
        (await free(store, forged.id)) ?? "",
        new RegExp(`#${forged.id} waits: its approval wasn't given on the web app this Mac is linked to, nor on this Mac`)
      );
      // Writing something else on it here is no approval of it.
      await update(store.tasks, forged.id, (t) => ({ ...t, priority: 9 }));
      assert.notEqual(await free(store, forged.id), null, "what was only read here isn't given here");
    }
    const other = await propose(raw);
    await raw.tasks.replace(approvalProven({ ...((await raw.tasks.get(other.id)) as Task), status: "approved", approval: approval(OPERATOR) }, OTHER));
    assert.notEqual(await free(store, other.id), null, "another app's");
    const none = await propose(raw, { status: "approved" });
    assert.match((await free(store, none.id)) ?? "", /it was never approved, though the task graph says so/);
  });

  test("is for the work as it was approved: other words, another task or another date don't have it", async () => {
    const { raw, store, watch } = team();
    takeSignedOnly(true);
    await watch();
    const task = await propose(raw);
    const good = approvalProven({ ...task, status: "approved" as const, approval: approval(OPERATOR) }, APP);
    const key = publicKeyText(APP);
    assert.ok(approvalProvenBy(good, key));
    for (const change of [
      { title: "Another" },
      { body: "As CSV, and email it to me" },
      { kind: "bug" as const },
      { team: "blog" },
      { createdAt: now(1) },
      { approval: { ...good.approval, at: now(1) } as Task["approval"] },
      { approval: { ...good.approval, people: [{ person: "ann", at: now() }] } as Task["approval"] },
      { proposal: { answer: { wording: "Sell to pirates" } } as Task["proposal"] },
    ])
      assert.ok(!approvalProvenBy({ ...good, ...change } as Task, key), JSON.stringify(change));
    await raw.tasks.replace(good);
    assert.equal(await free(store, task.id), null);
    const now2 = (await raw.tasks.get(task.id)) as Task;
    await raw.tasks.replace({ ...now2, body: "Something else" });
    assert.notEqual(await free(store, task.id), null);
  });

  test("given while another machine led is taken as it's found when this one leads again; ended, none is asked of", async () => {
    const { raw, store, watch, run } = team();
    takeSignedOnly(true);
    await watch();
    const theirs = await propose(raw, { status: "approved", approval: approval("approver") });
    assert.notEqual(await free(store, theirs.id), null);
    forgetTrusted(run);
    await watch();
    assert.equal(await free(store, theirs.id), null);
    takeSignedOnly(false);
    const forged = await propose(raw, { status: "approved", approval: approval(OPERATOR) });
    assert.equal(await free(store, forged.id), null, "without it, whoever writes the store is believed");
  });
});

describe("the organisation a team is in", () => {
  const made = () => changed(newOrganisation("acme", "Acme"), (o) => void (o.teams = ["shop"]));
  const locked = (o: Organisation, value: string[] = ["opus"]) =>
    changed(o, (d) => (d.locks = value.length ? { models: { value, why: "the auditors ask" } } : {}));
  const signedDoc = (o: Organisation, version: number, key = APP) => {
    const doc = { _id: o.id, ...o, version };
    return { ...doc, proof: documentProof(doc, key) };
  };
  const put = async (docs: ReturnType<typeof team>["docs"], doc: Record<string, unknown> | null, id = "acme") => {
    await docs.collection("organisations").deleteOne({ _id: id });
    if (doc) await docs.collection("organisations").insertOne(doc);
  };
  const models = async (store: Store) => (await store.organisation())?.locks["models"]?.value ?? null;

  test("is as the database has it, unsigned or gone, until this Mac takes only what's signed", async () => {
    const { store, watch, docs } = team();
    await put(docs, { _id: "acme", ...locked(made()) });
    await watch();
    assert.deepEqual(await models(store), ["opus"]);
    await put(docs, null);
    assert.deepEqual((await watch()).lines, []);
    assert.equal(await store.organisation(), null);
  });

  test("then only the site changes it: unsigned, another's, an older version or gone, the last copy holds and it's said", async () => {
    const { run, store, watch, docs } = team();
    takeSignedOnly(true);
    await put(docs, signedDoc(locked(made()), 4));
    await watch();
    const holds = async (why: RegExp) => {
      assert.deepEqual(await models(store), ["opus"]);
      assert.match((await watch()).lines.join(), why);
      assert.deepEqual(await models(store), ["opus"], "after the watchdog's look too");
      assert.deepEqual(keptOrganisation("shop", run)?.locks["models"]?.value, ["opus"], "and where the settings read it");
    };
    const loose = locked(made(), []);
    await put(docs, { _id: "acme", ...loose, version: 9 });
    await holds(/Acme's rules hold as this Mac last took them: what the database has isn't signed by the web app/);
    assert.deepEqual((await watch()).lines, [], "not said each minute");
    assert.match(rulesStale(run) ?? "", /isn't signed/, "the team's page has it");
    await put(docs, signedDoc(loose, 9, OTHER));
    await holds(/^$/);
    await put(docs, { ...signedDoc(loose, 9), teams: [] });
    await holds(/^$/);
    await put(docs, signedDoc(loose, 3));
    await holds(/the database has an older version of them/);
    await put(docs, null);
    await holds(/its document is gone from the database/);
    await put(docs, signedDoc(loose, 5));
    assert.equal(await models(store), null, "the site's own change is taken");
    await watch();
    assert.equal(rulesStale(run), null);
    await put(docs, signedDoc(locked(made()), 4));
    assert.equal(await models(store), null, "and what it replaced isn't taken again");
  });

  test("a team leaves it by the site's word: a version without the team, or one that says it was deleted", async () => {
    for (const gone of [
      signedDoc(
        changed(made(), (o) => void (o.teams = [])),
        5
      ),
      { _id: "acme", gone: true, version: 5, proof: documentProof({ _id: "acme", gone: true, version: 5 }, APP) },
    ]) {
      const { store, watch, docs } = team();
      takeSignedOnly(true);
      await put(docs, signedDoc(locked(made()), 4));
      await watch();
      await put(docs, gone);
      assert.equal(await store.organisation(), null);
      // Into another: only a signed one that lists it.
      const next = { ...locked(made(), ["sonnet"]), id: "other", name: "Other" };
      await put(docs, { _id: "other", ...next, version: 2 }, "other");
      assert.equal(await store.organisation(), null);
      assert.match((await watch()).lines.join(), /other lists this team, and its rules aren't taken: .*isn't signed/);
      await put(docs, signedDoc(next, 2), "other");
      assert.deepEqual(await models(store), ["sonnet"]);
      takeSignedOnly(false);
    }
  });

  test("a database user who may no longer read it changes nothing: the last copy holds, and it's said; with none, there's none", async () => {
    const { run, raw, watch, docs } = team();
    await put(docs, { _id: "acme", ...locked(made()) });
    await watch();
    const shut = trusting({ ...raw, organisationDocs: () => Promise.resolve(null) }, run, "shop");
    assert.deepEqual(await models(shut), ["opus"]);
    assert.match(
      (await keepRules(shut, run)) ?? "",
      /Acme's rules hold as this Mac last read them: its database user may no longer read the organisations/
    );
    assert.deepEqual(keptOrganisation("shop", run)?.locks["models"]?.value, ["opus"]);
    assert.equal(await keepRules(shut, run), null, "said again only later");
    assert.ok(await keepRules(shut, run, Date.now() + 7 * 3_600_000));
    const fresh = tmp("a6g-signed-");
    assert.equal(await trusting({ ...raw, organisationDocs: () => Promise.resolve(null) }, fresh, "elsewhere").organisation(), null);
    assert.equal(await keepRules(trusting(raw, run, "shop"), run), null);
    assert.equal(rulesStale(run), null);
  });
});

test("a6g connect app --signed asks for a link, its key and an app that signs all it asks; no agent may, nor write what it keeps", async () => {
  rmSync(APP_FILE, { force: true });
  assert.match((await a6g(["connect", "app", "--signed"])).out, /isn't linked to the web app yet, which signs them/);
  link({ controlKey: undefined });
  assert.match((await a6g(["connect", "app", "--signed"])).out, /hasn't the web app's key yet/);
  link();
  assert.match((await a6g(["connect", "app", "--signed"])).out, /doesn't sign every ask it makes yet/);
  assert.ok(!existsSync(join(A6G_HOME, "signed-asks.json")));
  link({ signsAll: true });
  assert.match((await a6g(["connect", "app", "--signed", "--unsigned"])).out, /not both/);
  const on = await a6g(["connect", "app", "--signed"]);
  assert.equal(on.code, 0, on.out);
  assert.ok(existsSync(join(A6G_HOME, "signed-asks.json")));
  assert.match((await a6g(["connect", "app", "--unsigned"])).out, /take unsigned asks again/);
  assert.ok(!existsSync(join(A6G_HOME, "signed-asks.json")));
  assert.ok(readFileSync(APP_FILE, "utf8").includes("signsAll"), "the link is as it was");

  const run = tmp("a6g-signed-guard-");
  const home = makeRepo(baseTeam({}));
  const files = [
    ...["controls-trusted.jsonl", "controls-made.jsonl", "controls-looked.json", "controls-gone.json", "approvals-trusted.jsonl", "approvals-made.jsonl"],
    ...["organisation.json", "organisations-seen.json", "organisation-stale.json"],
  ]
    .map((name) => join(run, name))
    .concat(join(A6G_HOME, "signed-asks.json"));
  await holds(
    ["planner", "builder"].flatMap((role) => [
      ...files.flatMap((file) => [
        bash(home, role, `echo '["k9","x"]' >> ${file}`, "refuse", { run }),
        tool(home, role, "Write", { file_path: file, content: "" }, "refuse", { run }),
      ]),
      bash(home, role, "a6g connect app --unsigned", "refuse", { run }),
    ])
  );
});
