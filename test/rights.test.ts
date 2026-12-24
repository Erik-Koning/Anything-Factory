// Where a team's organisation says who holds a right, the factory checks it for itself (lib/tasks/organisation.ts): as a
// proposal is approved or a question answered, as an ask is read (lib/control-trust.ts), and as work is claimed. With
// no such rule everything is the operator's, as ever.
import { a6g, baseTeam, bash, commit, fakeKeychain, git, holds, makeRepo, tmp, tool } from "./helpers.ts";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { briefFor } from "../lib/briefs.ts";
import { recordCheck } from "../lib/checks.ts";
import { loadTeam } from "../lib/config.ts";
import { happened } from "../lib/connect/happened.ts";
import { sift, tellRefused, trusting } from "../lib/control-trust.ts";
import type { Due } from "../lib/dispatch.ts";
import { OWN_ORGANISATION } from "../lib/organisation.ts";
import { addTask } from "../lib/tasks/add.ts";
import { answer, settleAnswered } from "../lib/tasks/answer.ts";
import {
  checkControl,
  actionControl,
  agreementControl,
  budgetControl,
  type Control,
  type Hold,
  holdOf,
  pauseControl,
  resumeControl,
  retireControl,
  settling,
} from "../lib/tasks/controls.ts";
import { DEFAULT_AGREEMENT } from "../lib/tasks/agreement.ts";
import { decide } from "../lib/tasks/decide.ts";
import { type ApprovalRules, type Ask, claimRefusal, isApproved, move, newTask, OPERATOR, type Score, type Task, WITHHELD } from "../lib/tasks/model.ts";
import { type MongoClientLike, storeOver } from "../lib/tasks/mongo.ts";
import {
  approvalRefusal,
  changed,
  needOf,
  newOrganisation,
  type Organisation,
  organisationFrom,
  type Right,
  type RightRule,
  rightRefusal,
  shut,
} from "../lib/tasks/organisation.ts";
import { groupRefusal } from "../lib/tasks/group.ts";
import { answerDirection, doneDirection, proposalAccepted } from "../lib/tasks/direction.ts";
import { withdrawPrinciple } from "../lib/tasks/principles.ts";
import { storeUri } from "../lib/tasks/mongoUri.ts";
import { summary } from "../lib/tasks/ops.ts";
import { pace } from "../lib/pace.ts";
import { type Store, update } from "../lib/tasks/store.ts";
import { FAKE_DRIVER, MongoClient } from "./fake-driver.ts";
import { fakeMongo } from "./fake-mongo.ts";

const RULES: ApprovalRules = { mode: "operator", maxSize: "M" } as ApprovalRules;
const SCORE: Score = { pain: 1, reach: 1, revenue: 1, wow: 1, distribution: 1, leverage: 1, urgency: 1, risk: 1, confidence: "asks", size: "S", why: "w" };
const ASK: Ask = {
  reason: "what donors see is yours",
  recommendation: "(a) it only ever shows less",
  headline: "Let staff take a person off the public pages?",
  options: ["Yes, an off switch", "Count first", "Not now"],
  builds: "a",
  drops: "c",
  by: "planner",
  at: "2026-11-28T00:00:00.000Z",
};
const soon = (): string => new Date(Date.now() - 60_000).toISOString();
const by = (...people: string[]) => people.map((person) => ({ person, at: new Date().toISOString() }));

// A team in an organisation whose `rights` are as given, held by the group ann and bob are in.
async function team(rights: Right[], { two = false, named = true }: { two?: boolean; named?: boolean } = {}) {
  const client = fakeMongo();
  const store = storeOver(client, { name: "shop", tasks: { store: "mongo", database: "a6g", lead: null } });
  const rule = (): RightRule => ({ people: [], groups: named ? ["leads"] : [], two, since: "" });
  const organisation = changed(
    newOrganisation("acme", "Acme", soon()),
    (o) => {
      o.teams = ["shop"];
      o.groups = { leads: { name: "Leads", people: ["ann", "bob"], teams: [], role: null, budget: null } };
      o.rights = Object.fromEntries(rights.map((r) => [r, rule()]));
    },
    soon()
  );
  await put(client, organisation);
  const add = (fields: Partial<Task> = {}) =>
    store.tasks.create(newTask({ team: "shop", title: "Orders list", kind: "feature", status: "proposed", by: "planner", score: SCORE, ...fields }));
  return { client, store, organisation, add };
}
const put = async (client: MongoClientLike, o: Organisation): Promise<void> => {
  const docs = client.db("a6g").collection("organisations");
  await docs.deleteOne({ _id: o.id });
  await docs.insertOne({ _id: o.id, ...o });
};

describe("approving, answering and adding approved work", () => {
  test("a proposal is approved by who holds it, whose ids it keeps, and by nobody else", async () => {
    const { store, add } = await team(["proposals"]);
    const task = await add();
    const approve = (approvals?: { person: string; at: string }[]) => decide(store, task.id, "approve", { who: OPERATOR, approval: RULES, approvals });
    await assert.rejects(approve(), /Acme gives approving proposals.* to Leads: it takes their yes on the web app/);
    await assert.rejects(approve(by("cy")), /to Leads/);
    const approved = await approve(by("bob"));
    assert.deepEqual(
      approved.approval?.people?.map((p) => p.person),
      ["bob"]
    );
  });

  test("where it takes two, approving takes two different people; sending it back or rejecting it takes one", async () => {
    const { store, add } = await team(["proposals"], { two: true });
    const task = await add();
    const approve = (...people: string[]) => decide(store, task.id, "approve", { who: OPERATOR, approval: RULES, approvals: by(...people) });
    await assert.rejects(approve("ann"), /two different people/);
    await assert.rejects(approve("ann", "ann"), /two different people/);
    assert.equal((await approve("ann", "bob")).status, "approved");
    const other = await add();
    assert.equal((await decide(store, other.id, "reject", { who: OPERATOR, approval: RULES, text: "no", approvals: by("ann") })).status, "rejected");
  });

  test("an answer that approves the work takes what approving it does; any other takes one of them", async () => {
    const { store, add } = await team(["proposals"], { two: true });
    const task = await add({ status: "question", ask: ASK });
    const say = (text: string, ...people: string[]) => answer(store, task.id, { who: OPERATOR, text, approvals: by(...people) });
    await assert.rejects(say("(a)", "ann"), /two different people/);
    assert.equal((await say("(b)", "ann")).status, "question");
    const built = await say("(a)", "ann", "bob");
    assert.equal(built.status, "approved");
    assert.equal(built.approval?.people?.length, 2);
  });

  test("a check that's the operator's is passed by who approves, two of them where it takes two; sending work back takes one", async () => {
    const { store, add } = await team(["proposals"], { two: true });
    const checks = { look: { title: "A look", before: "merging", do: ["ask operator"] } };
    const home = makeRepo(baseTeam({ name: "shop", board: "tasks" }), { ".a6g/handoffs.json": { extends: "flow", checks } });
    const loaded = loadTeam(home, { strict: false });
    const sha = "3f9c2e1d0aa1b2c3d4e5f60718293a4b5c6d7e8f";
    const task = await add({ status: "review", branch: "a6g/b1-list", sha });
    const give = async (verdict: "pass" | "issues", people: string[] | null, about = "a6g/b1-list") => {
      const ask = { task: task.id, check: "look", title: "A look", subject: about, sha, verdict, note: "the total is wrong" };
      const control = people && (await store.controls.create({ ...checkControl("shop", "web:s1", ask), approvals: by(...people) })).id;
      const said = { check: "look", subject: "a6g/b1-list", sha, verdict, note: ask.note, by: OPERATOR, ...(control ? { control } : {}) };
      return recordCheck({ home, team: loaded, store }, said, task.id);
    };
    await assert.rejects(give("pass", null), /Acme gives approving proposals.* to Leads: it takes their yes on the web app/);
    await assert.rejects(give("pass", ["ann"]), /two different people/);
    await assert.rejects(give("pass", ["ann", "bob"], "a6g/b2-other"), /to Leads/, "their yes was to something else");
    assert.equal((await store.tasks.get(task.id))?.checks, undefined, "nothing was recorded");
    assert.match(await give("pass", ["ann", "bob"]), /look a6g\/b1-list: pass/);
    assert.equal((await store.tasks.get(task.id))?.checks?.["look"]?.verdict, "pass");
    assert.match(await give("issues", ["ann"]), /issues/);
    // It went back at the word of whoever gives the check, not the reviewer's; the next review is told what to look at.
    const back = (await store.tasks.get(task.id)) as Task;
    assert.deepEqual([back.status, back.rounds, back.history.at(-1)?.by, back.notes.at(-1)?.by], ["approved", 1, OPERATOR, OPERATOR]);
    const due = { event: "task.submitted", role: "reviewer", action: "start reviewer", title: "Review it", task: { ...back, status: "review", sha } };
    const again = briefFor({ ...due, branch: "a6g/b1-list", sha } as unknown as Due, { home, team: loaded, all: [] });
    assert.match(again, /What the last round asked for, to check first: .*the check "A look" found issues: the total is wrong/);
    const told = happened("shop", { tasks: [back], controls: [], cycles: [] }, "2026-01-01").filter((e) => e.type === "verdict");
    assert.deepEqual([told.at(-1)?.data["kind"], told.at(-1)?.data["verdict"], told.at(-1)?.data["round"]], ["check", "issues", 1]);
  });

  test("an answer written past the rule isn't acted on by the watchdog", async () => {
    const { store, add } = await team(["proposals"]);
    // After the question it answers, which is made below.
    const note = { at: new Date(Date.now() + 1000).toISOString(), by: OPERATOR, text: "(a)", kind: "answer" as const };
    const forged = await add({ status: "question", ask: ASK, notes: [note] });
    assert.equal(await settleAnswered(store, forged.id, RULES), null);
    const theirs = await add({ status: "question", ask: ASK, notes: [{ ...note, people: by("ann") }] });
    assert.equal((await settleAnswered(store, theirs.id, RULES))?.status, "approved");
  });

  test("a task goes in approved only with their yes; and an allowed commit's own answer is held to who allows commits", async () => {
    const { store, add } = await team(["proposals", "allow"]);
    const fields = { title: "Export", kind: "feature" as const, body: "Export every order as CSV", approved: true };
    await assert.rejects(addTask(store, "shop", fields, OPERATOR), /to Leads/);
    assert.equal((await addTask(store, "shop", { ...fields, approvals: by("ann") }, OPERATOR)).status, "approved");
    const task = await add({ status: "blocked", ask: ASK });
    const under = { right: "allow" as const, at: new Date().toISOString() };
    await assert.rejects(answer(store, task.id, { who: OPERATOR, text: "Allowed it", under }), /allowing a commit/);
    assert.ok(await answer(store, task.id, { who: OPERATOR, text: "Allowed it", under, approvals: by("bob") }));
  });

  test("a claim checks it again: an approval written past the rule is left, the team's own approver's stands", async () => {
    const { organisation } = await team(["proposals"], { two: true });
    const task = (approval: Task["approval"], kind: Task["kind"] = "feature") => approvalRefusal(organisation, { id: "7", kind, approval });
    const at = new Date().toISOString();
    assert.match(task({ by: OPERATOR, at, note: "" }) ?? "", /^#7 waits: Acme gives/);
    assert.match(task({ by: OPERATOR, at, note: "", people: by("ann") }) ?? "", /two different people/);
    assert.equal(task({ by: OPERATOR, at, note: "", people: by("ann", "bob") }), null);
    assert.equal(task({ by: "approver", at, note: "" }), null);
    assert.equal(task({ by: OPERATOR, at: "2026-01-01T00:00:00.000Z", note: "" }), null, "approved before there was a rule");
    assert.equal(task({ by: OPERATOR, at, note: "" }, "direction"), null, "the direction is a right of its own");
    assert.equal(approvalRefusal(null, { id: "7", kind: "feature", approval: { by: OPERATOR, at, note: "" } }), null);
  });
});

// Someone who held it and left, or a group that emptied: the right is nobody's, never everyone's.
describe("a right nobody is left to hold", () => {
  const at = new Date().toISOString();
  const rule = (o: Organisation) => o.rights.proposals as RightRule;

  test("stays shut, for one person or two, until an admin names someone", async () => {
    for (const two of [false, true]) {
      const { organisation } = await team(["proposals"], { two });
      const left = changed(organisation, (o) => (o.groups["leads"]!.people = []), undefined, { byDirectory: true });
      assert.equal(shut(left, "proposals"), true);
      const later = new Date(Date.now() + 1000).toISOString();
      for (const people of [undefined, by("ann"), by("ann", "bob"), by("cy", "dee")])
        assert.match(
          rightRefusal(left, "proposals", people, later) ?? "",
          /to people who have all left: it waits until an admin of Acme names who holds it/
        );
      const none = changed(organisation, (o) => (o.rights.proposals = { people: [], groups: [], two, since: "" }), undefined, { byDirectory: true });
      assert.notEqual(rightRefusal(none, "proposals", by("ann", "bob"), later), null, "naming nobody is nobody too");
    }
  });

  test("by hand it's refused before it comes to that; and one that's short already holds up nothing else", async () => {
    const { organisation } = await team(["proposals"], { two: true });
    const without =
      (...gone: string[]) =>
      (o: Organisation) => {
        for (const id of gone) for (const g of Object.values(o.groups)) g.people = g.people.filter((p) => p !== id);
      };
    assert.throws(() => changed(organisation, without("ann")), /takes two people, and fewer than two hold it: name someone else for it first/);
    const { organisation: one } = await team(["proposals"]);
    assert.ok(changed(one, without("ann")));
    assert.throws(() => changed(one, without("ann", "bob")), /Nobody holds Approve proposals then: name someone else/);
    const short = changed(organisation, without("ann"), undefined, { byDirectory: true });
    assert.equal(changed(short, (o) => (o.name = "Acme Ltd")).name, "Acme Ltd");
    assert.throws(() => changed(short, without("bob")), /fewer than two hold it/, "and it doesn't get shorter by hand");
    const again = changed(short, (o) => o.groups["leads"]!.people.push("cy"));
    assert.equal(rightRefusal(again, "proposals", by("bob", "cy"), new Date(Date.now() + 1000).toISOString()), null);
  });

  test("left to anyone who may, but two of them, is said by its own word, and takes any two", async () => {
    const { organisation } = await team([]);
    const o = changed(organisation, (d) => (d.rights.proposals = { people: [], groups: [], anyone: true, two: true, since: "" }));
    const later = new Date(Date.now() + 1000).toISOString();
    assert.equal(shut(o, "proposals"), false);
    assert.match(rightRefusal(o, "proposals", by("ann"), later) ?? "", /two different people/);
    assert.equal(rightRefusal(o, "proposals", by("ann", "zed"), later), null);
    assert.throws(() => changed(o, (d) => (rule(d).people = ["ann", "bob"])), /name who holds it, or leave it to anyone who may/);
    assert.equal(organisationFrom({ ...o })?.rights.proposals?.anyone, true, "and it reads back");
  });

  test("what was refused under one rule isn't made good by the next: each is held to the rule of its day", async () => {
    const { organisation } = await team(["proposals"], { two: true });
    const task = (people: string[], when: string): Pick<Task, "id" | "kind" | "approval"> => ({
      id: "7",
      kind: "feature",
      approval: { by: OPERATOR, at: when, note: "", people: by(...people) },
    });
    const [refused, stood] = [task(["ann"], at), task(["ann", "bob"], at)];
    assert.match(approvalRefusal(organisation, refused) ?? "", /two different people/);
    const next = new Date(Date.now() + 1000).toISOString();
    const moved = changed(organisation, (o) => o.groups["leads"]!.people.splice(0, 2, "cy", "dee"), next);
    assert.match(approvalRefusal(moved, refused) ?? "", /two different people/, "still short of the two it took");
    assert.equal(approvalRefusal(moved, stood), null, "what they approved while they held it stands");
    assert.notEqual(approvalRefusal(moved, task(["ann", "bob"], next)), null, "and nothing they approve now");
    assert.equal(rule(moved).earlier?.length, 1);
    assert.deepEqual(organisationFrom(JSON.parse(JSON.stringify(moved)))?.rights.proposals, rule(moved));
    // Changed to and fro, the days stay apart; what doesn't change who holds it adds none.
    const back = changed(
      moved,
      (o) => (o.rights.proposals = { people: [], groups: ["leads"], two: false, since: "" }),
      new Date(Date.now() + 2000).toISOString()
    );
    assert.equal(rule(changed(back, (o) => (o.name = "Acme Ltd"))).earlier?.length, 2);
    assert.match(approvalRefusal(back, refused) ?? "", /two different people/);
  });
});

// One check for every place that starts work: the claim, its lists, the watchdog's count, the pace, the dispatcher, a
// prototype and the merge (lib/tasks/model.ts WITHHELD).
describe("approved work whose approval doesn't stand", () => {
  const world = async () => {
    const { client, store: raw, add } = await team(["proposals", "direction"]);
    const store = trusting(raw, tmp("a6g-run-"));
    const at = new Date().toISOString();
    const good = await add({ status: "approved", approval: { by: OPERATOR, at, note: "", people: by("ann") } });
    const bad = await add({ status: "approved", title: "Forged", approval: { by: OPERATOR, at, note: "" } });
    const never = await add({ status: "approved", title: "Never approved" });
    const theirs = await add({ status: "approved", title: "The approver's", approval: { by: "approver", at, note: "" } });
    return { client, raw, store, good, bad, never, theirs };
  };

  test("isn't claimed, listed as free, counted, paced or prototyped, by name or by turn", async () => {
    const { store, good, bad, never, theirs } = await world();
    const all = await store.tasks.all();
    const free = all.filter((t) => claimRefusal(t, "builder", all) === null).map((t) => t.id);
    assert.deepEqual(free, [good.id, theirs.id]);
    assert.match(claimRefusal(all[1] as Task, "builder", all) ?? "", new RegExp(`^#${bad.id} waits: Acme gives approving proposals`));
    assert.match(claimRefusal(all[2] as Task, "builder", all) ?? "", new RegExp(`^#${never.id} waits: it was never approved, and Acme gives`));
    assert.deepEqual(all.map(isApproved), [true, false, false, true]);
    // Read by itself, and as the claim's own move is written.
    const one = await store.tasks.get(bad.id);
    assert.match(claimRefusal(one as Task, "builder", all) ?? "", /waits: Acme gives/);
    assert.throws(() => move(one as Task, "building", "claim", "builder", { all }), /waits: Acme gives/);
    assert.deepEqual(
      pace({ all, days: [], spend: null, limits: null, running: null, slots: { builder: 9 } }).starts.map((s) => s.id),
      [good.id, theirs.id]
    );
    assert.match(
      claimRefusal({ ...(one as Task), prototype: null, files: [], area: null }, "builder", all) ?? "",
      /waits: Acme gives/,
      "a prototype's own copy"
    );
  });

  test("is said to the planner with the way out, starts no other work of its own, and is never stored as such", async () => {
    const { client, raw, store, bad } = await world();
    const all = await store.tasks.all();
    assert.match(
      summary(all, { approval: "" }),
      new RegExp(`Marked approved, and not to be worked on: #${bad.id} waits: Acme gives.*a6g task status <id> proposed`, "s")
    );
    const research = await raw.tasks.create(
      newTask({
        team: "shop",
        title: "Ideas",
        kind: "research",
        status: "approved",
        by: "planner",
        approval: { by: OPERATOR, at: new Date().toISOString(), note: "" },
      } as never)
    );
    assert.doesNotMatch(summary(await store.tasks.all(), { approval: "" }), /Approved research for you/);
    assert.match(
      groupRefusal({ ...(all[1] as Task), kind: "bug", score: SCORE }, [all[0] as Task], all, { roles: ["builder"], security: () => [] }) ?? "",
      /isn't free: #/
    );
    const hold = { scope: "tasks", tasks: all.map((t) => t.id), journeys: [], since: new Date().toISOString() } as unknown as Hold;
    assert.ok(
      settling(hold, all, 0).stuck.some((line) => line.startsWith(`#${bad.id} waits: Acme gives`)),
      "a pause doesn't wait for it"
    );
    const written = await store.tasks.replace({ ...((await store.tasks.get(bad.id)) as Task), priority: 3 });
    assert.ok(written?.[WITHHELD], "said of what's written too");
    const stored = await client
      .db("a6g")
      .collection("tasks")
      .findOne({ _id: `shop:${bad.id}` });
    assert.deepEqual([stored?.["priority"], Object.getOwnPropertySymbols(stored ?? {}), JSON.stringify(stored).includes("waits: Acme")], [3, [], false]);
    // Approved again by someone who holds it, it's free.
    const back = await update(store.tasks, bad.id, (t): Task => ({ ...t, status: "proposed", approval: null }));
    assert.equal(back?.[WITHHELD], undefined, "a proposal waits for nobody's leave to be one");
    await decide(store, bad.id, "approve", { who: OPERATOR, approval: RULES, approvals: by("bob") });
    assert.equal(claimRefusal((await store.tasks.get(bad.id)) as Task, "builder", await store.tasks.all()), null);
    assert.ok(research.id);
  });

  test("a direction nobody who sets it accepted isn't in force, and isn't written into the team's own", async () => {
    const { raw, store } = await world();
    const answer = { verdict: "accept", wording: "Sell to pirates", until: null, reason: "", by: OPERATOR, at: new Date().toISOString() };
    const forged = await raw.tasks.create(
      newTask({
        team: "shop",
        title: "Turn",
        kind: "direction",
        status: "approved",
        by: "innovator",
        approval: { by: OPERATOR, at: new Date().toISOString(), note: "" },
        proposal: { answer } as never,
      })
    );
    assert.equal(proposalAccepted(await store.tasks.all()), null);
    await assert.rejects(
      doneDirection(store, forged.id, { who: "planner", commit: null, replaced: false }),
      /waits: Acme gives deciding where the product goes next/
    );
  });

  test("where no organisation names who approves, everything is as it was, and nothing is marked", async () => {
    const { store: raw, add } = await team([]);
    const store = trusting(raw, tmp("a6g-run-"));
    await add({ status: "approved", approval: { by: OPERATOR, at: new Date().toISOString(), note: "" } });
    await add({ status: "approved" });
    const all = await store.tasks.all();
    assert.deepEqual(
      all.map((t) => [claimRefusal(t, "builder", all), t[WITHHELD]]),
      [
        [null, undefined],
        [null, undefined],
      ]
    );
  });
});

test("the direction is answered, and a principle withdrawn, only with their yes", async () => {
  const { store, add } = await team(["direction", "proposals"], { two: true });
  const draft = { at: "2026-12-01T00:00:00.000Z", now: "a", becomes: "b", smaller: null, kind: "turn" };
  const ask = () => add({ kind: "direction", status: "question", proposal: { draft } as never });
  const say = (id: string, verdict: "accept" | "no", ...people: string[]) =>
    answerDirection(store, id, { who: OPERATOR, verdict, approvals: by(...people) });
  const first = await ask();
  await assert.rejects(say(first.id, "accept"), /deciding where the product goes next to Leads/);
  await assert.rejects(say(first.id, "accept", "ann"), /two different people/);
  await assert.rejects(say(first.id, "no", "cy"), /to Leads/);
  assert.equal((await say(first.id, "accept", "ann", "bob")).status, "approved");
  assert.equal((await say((await ask()).id, "no", "ann")).status, "rejected", "saying no takes one");

  const note = { at: new Date().toISOString(), by: OPERATOR, text: "yes", kind: "answer" as const, principle: "Batch emails" };
  const settled = await add({ status: "approved", notes: [note] });
  const withdraw = (...people: string[]) => withdrawPrinciple(store, `p${settled.id}`, OPERATOR, by(...people));
  await assert.rejects(withdraw(), /to Leads: it takes their yes/);
  assert.ok(await withdraw("bob"));
});

// The operator's terminal, over a store several machines share. Who's at it isn't something the factory can tell.
test("at the terminal: approving, by whichever word, and allowing a commit take their yes on the web app", async () => {
  fakeKeychain();
  const file = join(tmp("a6g-db-"), "graph.json");
  storeUri(`mongodb://fake${file}`);
  const env = { NODE_OPTIONS: FAKE_DRIVER, A6G_RUN: tmp("a6g-run-") };
  const home = makeRepo(baseTeam({ name: "shop", tasks: { store: "mongo", database: "a6g", lead: null } } as never));
  const { organisation } = await team(["proposals", "allow"]);
  const client = await new MongoClient(`mongodb://fake${file}`).connect();
  await put(client, organisation);
  const store = storeOver(client, { name: "shop", tasks: { store: "mongo", database: "a6g", lead: null } });
  await store.tasks.create(newTask({ team: "shop", title: "Orders list", kind: "feature", status: "proposed", by: "planner", score: SCORE }));
  const sha = git(home, "rev-parse", "HEAD");
  const allow = (over: object, ...people: string[]) => ({
    ...actionControl("shop", "web:s1", "allow", "", undefined, { task: "1", branch: "a6g/b1", sha, why: "why", ...over }),
    approvals: by(...people),
  });
  const [good, another] = [await store.controls.create(allow({}, "ann")), await store.controls.create(allow({ sha: "1234567890abcdef" }, "ann"))];
  await client.close();
  const run = (...args: string[]) => a6g(args, { cwd: home, env });

  for (const args of [
    ["approve", "1"],
    ["status", "1", "approved"],
    ["status", "1", "review"],
  ]) {
    const { code, out } = await run("task", ...args);
    assert.equal(code, 2, `${args.join(" ")}: ${out}`);
    assert.match(out, /Acme gives approving proposals.* to Leads: it takes their yes on the web app/, args.join(" "));
  }
  assert.equal((await run("task", "status", "1", "researching")).code, 0, "what starts no work is the operator's as ever");

  const harness = (...more: string[]) => run("harness", "allow", "a6g/b1", "--sha", sha, "--why", "why", ...more);
  assert.match((await harness()).out, /Acme gives allowing a commit that checks less to Leads/);
  assert.match((await harness("--control", another.id)).out, /to Leads/, "their yes was to another commit");
  const done = await harness("--control", good.id);
  assert.equal(done.code, 0, done.out);
});

test("a branch merges only when its task's approval stands, whoever built and reviewed it", async () => {
  fakeKeychain();
  const file = join(tmp("a6g-db-"), "graph.json");
  storeUri(`mongodb://fake${file}`);
  const run = tmp("a6g-run-");
  const env = { NODE_OPTIONS: FAKE_DRIVER, A6G_RUN: run };
  const home = makeRepo(baseTeam({ name: "shop", tasks: { store: "mongo", database: "a6g", lead: null } } as never));
  const { organisation } = await team(["proposals"]);
  const withStore = async <R>(fn: (store: Store) => Promise<R>): Promise<R> => {
    const client = await new MongoClient(`mongodb://fake${file}`).connect();
    await put(client, organisation);
    const out = await fn(storeOver(client, { name: "shop", tasks: { store: "mongo", database: "a6g", lead: null } }));
    await client.close();
    return out;
  };
  const approval = (...people: string[]) => ({ by: OPERATOR, at: new Date().toISOString(), note: "", people: by(...people) });
  const branch = "a6g/b1-orders";
  await withStore((store) =>
    store.tasks.create(
      newTask({
        team: "shop",
        title: "Orders list",
        kind: "feature",
        status: "review",
        by: "planner",
        score: SCORE,
        branch,
        approval: approval(),
      } as never)
    )
  );
  writeFileSync(join(run, "organisation.json"), JSON.stringify(organisation));
  git(home, "checkout", "-q", "-b", branch, "a6g/next");
  const sha = commit(home, { "src/orders.ts": "export const orders = 1;\n" }, "orders");
  git(home, "checkout", "-q", "a6g/next");
  const passed = await a6g(["verdict", "review", branch, "approve", "--sha", sha, "--risk", "low", "--note", "ok"], {
    cwd: home,
    env: { ...env, A6G_HOME_DIR: home, A6G_TEAM: "shop", A6G_ROLE: "reviewer" },
  });
  assert.equal(passed.code, 0, passed.out);
  const merge = () => a6g(["merge", branch], { cwd: home, env: { ...env, A6G_HOME_DIR: home } });
  const before = git(home, "rev-parse", "a6g/next");
  const refused = await merge();
  assert.equal(refused.code, 2, refused.out);
  assert.match(refused.out, /#1 waits: Acme gives approving proposals/);
  assert.equal(git(home, "rev-parse", "a6g/next"), before);
  await withStore((store) => update(store.tasks, "1", (t) => ({ ...t, approval: approval("ann") })));
  const merged = await merge();
  assert.equal(merged.code, 0, merged.out);
});

describe("asks to a team's lead", () => {
  const at = new Date().toISOString();
  const numbered = (...asks: Omit<Control, "id" | "version">[]): Control[] => asks.map((c, i) => ({ ...c, id: `k${i + 1}`, version: 1 }));

  test("each ask takes its right; stopping a team, and what machines record, take none", () => {
    const need = (c: Omit<Control, "id" | "version">) => needOf(c)?.right ?? null;
    assert.equal(need(budgetControl("shop", "web:s1", null)), "rules");
    assert.equal(need(agreementControl("shop", OPERATOR, DEFAULT_AGREEMENT)), "rules");
    assert.equal(need(resumeControl("shop", "web:s1")), "run");
    assert.equal(need(actionControl("shop", "web:s1", "upgrade", "")), "run");
    assert.equal(need(actionControl("shop", "web:s1", "allow", "")), "allow");
    assert.equal(need(retireControl("shop", "web:s1", "")), "run");
    assert.equal(need(retireControl("shop", OPERATOR, "")), null, "a Mac's own record of taking it off");
    assert.equal(need(pauseControl([], "shop", { scope: "now", by: "web:s1" })), null);
    assert.equal(need(actionControl("shop", "web:s1", "interrupt", "")), null);
    assert.equal(need(resumeControl("shop", "budget")), null);
  });

  test("what doesn't carry their yes is left out of what a machine reads, whatever date it gives itself", async () => {
    const { organisation } = await team(["run", "rules"]);
    const controls = numbered(
      pauseControl([], "shop", { scope: "now", by: "web:s1" }, at),
      resumeControl("shop", "web:s9", "", at),
      resumeControl("shop", "web:s9", "", "2020-01-01T00:00:00.000Z"),
      { ...budgetControl("shop", "web:s1", null, at), approvals: by("ann") }
    );
    const { kept, refused } = sift(controls, organisation);
    assert.deepEqual(
      kept.map((c) => c.id),
      ["k1", "k4"]
    );
    assert.deepEqual(
      refused.map((r) => r.control.id),
      ["k2", "k3"],
      "backdating it doesn't put it under the rule of another day"
    );
    assert.equal(holdOf(kept)?.scope, "now", "the team stays paused");
    assert.deepEqual(sift(controls, null).refused, [], "with no organisation, all are the operator's as ever");
  });

  test("the watchdog says each once, tells the web app of an action, and a rule that changes later lets none through", async () => {
    const { client, store: raw, organisation } = await team(["run"]);
    const run = tmp("a6g-run-");
    const store = trusting(raw, run);
    await raw.controls.create(actionControl("shop", "web:s9", "wake", ""));
    await raw.controls.create(resumeControl("shop", "web:s9"));
    assert.deepEqual(await store.controls.all(), []);
    const tell = async () => tellRefused(run, "shop", store, (await store.sifted!()).refused);
    const said = await tell();
    assert.equal(said.length, 2);
    assert.match(said[0] ?? "", /didn't act on k1 \(wake, asked by web:s9\): Acme gives resuming/);
    assert.deepEqual(await tell(), []);
    const acted = (await store.controls.all()).map((c) => c.acted);
    assert.deepEqual(
      acted.map((a) => [a?.of, a?.outcome]),
      [["k1", "failed"]]
    );
    await put(
      client,
      changed(organisation, (o) => (o.rights = {}))
    );
    assert.deepEqual(
      (await store.controls.all()).map((c) => c.kind),
      ["acted"]
    );
    // From here on it's the operator's again.
    await store.controls.create(resumeControl("shop", OPERATOR));
    assert.equal((await store.controls.all()).at(-1)?.kind, "resume");
  });

  test("at the terminal, an ask that takes someone's yes is refused as it's made, and a pause never is", async () => {
    const { store: raw } = await team(["rules", "run"]);
    const store = trusting(raw, tmp("a6g-run-"));
    await assert.rejects(store.controls.create(budgetControl("shop", OPERATOR, null)), /it takes their yes on the web app/);
    await assert.rejects(store.controls.create(resumeControl("shop", OPERATOR)), /Leads/);
    assert.equal((await store.controls.create(pauseControl([], "shop", { scope: "now", by: OPERATOR }))).kind, "pause");
    assert.equal((await store.controls.create(resumeControl("shop", "budget"))).kind, "resume", "the budget's own resume");
  });
});

test("no member writes the organisation's rules, whichever file has them", async () => {
  const home = makeRepo(baseTeam({}));
  const run = tmp("a6g-run-");
  const files = [OWN_ORGANISATION, join(run, "organisation.json"), join(run, "controls-refused.json")];
  await holds(
    ["planner", "builder"].flatMap((role) =>
      files.flatMap((file) => [
        tool(home, role, "Write", { file_path: file, content: "{}" }, "refuse", { run }),
        bash(home, role, `echo '{}' > ${file}`, "refuse", { run }),
      ])
    )
  );
});
