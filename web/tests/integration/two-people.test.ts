// What takes two people, from the first one's form to the second one's yes, through the site's own actions
// (tests/site.ts): who may agree, to what exactly, that they're shown all of it, that it runs once, and what it carries
// to the team's Mac.
import assert from "node:assert/strict";
import { after, before, beforeEach, describe, test } from "node:test";
import { newTask, OPERATOR, type Task } from "../../../lib/tasks/model.ts";
import type { Organisation, Right } from "../../../lib/tasks/organisation.ts";
import { approvalProvenBy } from "../../../lib/tasks/signed.ts";
import type { AskWaiting } from "../../server/approvals.ts";
import { as, closeSite, type Fields, page, send, sendOver, site, type Site, someone, type Someone, teamAt, viewerOf, wordsOf } from "../site.ts";

let s: Site;
let op: Someone, ann: Someone, bob: Someone, cat: Someone, dan: Someone;
// Ann and Bob are Acme's admins; Cat only a member who holds approving proposals and changing the rules by name, as they
// do; Dan a member who holds nothing.
const people = (o: Organisation): void => {
  o.people = { [ann.id]: "admin", [bob.id]: "admin", [cat.id]: "member", [dan.id]: "member" };
  o.rights = Object.fromEntries(
    (["proposals", "rules", "allow", "direction"] as Right[]).map((right) => [
      right,
      { people: [ann.id, bob.id, cat.id], groups: [], two: true, since: "" },
    ])
  );
};
before(async () => {
  s = await site();
  op = await someone("op@host.example", { admin: true });
  [ann, bob, cat, dan] = await Promise.all([
    someone("ann@acme.example"),
    someone("bob@acme.example"),
    someone("cat@acme.example"),
    someone("dan@acme.example"),
  ]);
  await teamAt("shop", { operator: { technical: true } });
  await teamAt("cafe");
  await teamAt("deli");
  await s.createOrganisation("acme", "Acme");
  await s.moveTeam("shop", "acme");
});
beforeEach(async () => {
  await s.changeOrganisation("acme", people);
  await s.authDb().collection("approvals").deleteMany({});
  await s.graphDb().collection("controls").deleteMany({});
});
after(closeSite);

const EMPTY = { error: null, title: "", body: "", kind: "", severity: "", parent: "", after: "", approved: true };
const budget = (who: Someone, more: Fields = {}) =>
  send(who, s.teamActions.budgetAction, { team: "shop", unit: "usd", daily: "500", weekly: "", total: "", code: who.code(), ...more });
const add = (who: Someone, more: Fields = {}) =>
  sendOver(who, s.teamActions.addTaskAction, EMPTY, { team: "shop", title: "Export the orders", body: "Every order as CSV, one file a day.", kind: "feature", severity: "", parent: "", after: "", approved: "yes", ...more }) as Promise<{ error?: string | null; redirected?: string }>; // prettier-ignore
const agree = (who: Someone, ask: AskWaiting | string, code = who.code()) =>
  send(who, s.approvalActions.agreeAction, { id: typeof ask === "string" ? ask : ask.id, code });
const waiting = async (who: Someone): Promise<AskWaiting[]> => as(who, async () => s.approvals.asksFor(await viewerOf(who)));
const only = async (who: Someone): Promise<AskWaiting> => {
  const all = await waiting(who);
  assert.equal(all.length, 1, JSON.stringify(all.map((a) => a.says)));
  return all[0] ?? assert.fail();
};
const store = () => s.factory.storeFor("shop");
const controls = () => store().controls.all();
const SCORE = {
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
} as const;
const proposal = (title: string, team = "shop"): Promise<Task> =>
  s.factory
    .storeFor(team)
    .tasks.create(newTask({ team, title, body: "What it is.", kind: "feature", status: "proposed", by: "planner", score: { ...SCORE } }));
const decide = (who: Someone, task: Task, more: Fields = {}) =>
  send(who, s.teamActions.decideAction, { team: task.team, id: task.id, decision: "approve", text: "", seen: String(task.version), ...more });

describe("who agrees", () => {
  test("someone else who holds the right, with a code of their own; never whoever asked", async () => {
    assert.match((await budget(ann)).ok ?? "", /^Asked: set the budget.*Acme asks for two people/);
    assert.deepEqual(await controls(), [], "nothing is done yet");
    const ask = await only(bob);
    assert.match((await agree(ann, ask)).error ?? "", /It takes someone else's yes/);
    assert.match((await agree(bob, ask, "000000")).error ?? "", /code/i);
    assert.match((await agree(bob, ask, "")).error ?? "", /6-digit code/);
    assert.match((await agree(dan, ask)).error ?? "", /settled already/, "Dan holds nothing, and isn't told of it");
    assert.deepEqual(await controls(), []);
    assert.ok((await agree(bob, ask)).ok);
    assert.deepEqual(
      (await controls())[0]?.approvals?.map((a) => a.person),
      [ann.id, bob.id]
    );
  });

  test("a code too where the action asks for none itself", async () => {
    const task = await proposal("Tidy the footer");
    assert.match((await decide(ann, task)).ok ?? "", /^Asked: approve/);
    const ask = await only(bob);
    assert.match((await agree(bob, ask, "")).error ?? "", /6-digit code/);
    assert.equal((await store().tasks.get(task.id))?.status, "proposed");
    assert.ok((await agree(bob, ask)).ok);
    assert.equal((await store().tasks.get(task.id))?.status, "approved");
  });

  test("not once the first of them doesn't hold the right any more, nor once it ran out", async () => {
    await budget(ann);
    const ask = await only(bob);
    await s.changeOrganisation("acme", (o) => void (o.rights.rules = { people: [bob.id, cat.id], groups: [], two: true, since: "" }));
    assert.match((await agree(bob, ask)).error ?? "", /Whoever asked for it doesn't hold that right any more/);
    await s.changeOrganisation("acme", people);
    const approvals = s.authDb().collection("approvals");
    await approvals.updateMany({}, { $set: { expiresAt: new Date(Date.now() - 1000) } });
    assert.deepEqual(await waiting(bob), []);
    assert.match((await agree(bob, ask)).error ?? "", /ran out/);
    // Nor by the action itself, past the page.
    assert.match((await budget(bob, { approval: ask.id })).error ?? "", /settled already, or ran out/);
    assert.deepEqual(await controls(), []);
  });

  test("each is shown what they may agree to or asked themselves, and nobody anything else", async () => {
    await budget(ann);
    await decide(ann, await proposal("Tidy the header"));
    const approvalsPage = await import("../../app/approvals/page.tsx");
    const seenBy = async (who: Someone) => wordsOf(await page(who, approvalsPage as never, {}));
    assert.equal((await waiting(cat)).length, 2);
    assert.deepEqual(await waiting(dan), []);
    assert.match(await seenBy(dan), /Nothing waits for a second person's yes/);
    assert.match(await seenBy(ann), /It waits for someone else who may/);
    // The installation's admin isn't one of those named.
    assert.deepEqual(await waiting(op), []);
    await s.changeOrganisation("acme", (o) => void (o.rights.rules = { people: [ann.id, bob.id], groups: [], two: true, since: "" }));
    assert.deepEqual(
      (await waiting(cat)).map((a) => a.action),
      ["decideAction"]
    );
  });
});

test("what became of an ask is said for 30 days, to whoever asked and whoever could have answered, and to nobody else", async () => {
  const approvalsPage = await import("../../app/approvals/page.tsx");
  const seenBy = async (who: Someone) => wordsOf(await page(who, approvalsPage as never, {}));
  await budget(ann);
  assert.ok((await agree(bob, await only(bob))).ok);
  const task = await proposal("Tidy the shelves");
  await decide(ann, task);
  assert.ok((await send(cat, s.approvalActions.dropAction, { id: (await only(cat)).id })).ok);
  await budget(bob, { daily: "700" });
  await s
    .authDb()
    .collection("approvals")
    .updateOne({ state: "waiting" }, { $set: { expiresAt: new Date(Date.now() - 1000) } });
  const ann_ = await seenBy(ann);
  assert.match(ann_, /Nothing waits for a second person's yes.*Settled in the last 30 days/);
  assert.match(ann_, /Set the budget: \$500 a day.*? agreed to shop · asked by you, .*? · agreed to by bob/);
  assert.match(ann_, /Tidy the shelves.*? refused shop · asked by you, .*? · refused by cat/);
  assert.match(ann_, /Set the budget: \$700 a day.*? ran out shop · asked by bob, .*? · nobody else agreed in time, so it wasn't done/);
  assert.match(await seenBy(bob), /agreed to by you/);
  assert.doesNotMatch(await seenBy(dan), /Settled/, "Dan could have answered none of them");
  // One who asked reads how it ended, though they hold the right no more.
  await s.changeOrganisation("acme", (o) => void (o.rights.proposals = { people: [bob.id, cat.id], groups: [], two: true, since: "" }));
  assert.match(await seenBy(ann), /Tidy the shelves.*? refused by cat/);
  const kept = await as(ann, async () => s.approvals.settledFor(await viewerOf(ann)));
  assert.ok(
    kept.every((ask) => !("fields" in ask)),
    "what the form held isn't brought back"
  );
});

describe("what's agreed to", () => {
  test("is what was asked: the same fields, for the same team, right and action", async () => {
    await budget(ann);
    const { id } = await only(bob);
    assert.match((await budget(bob, { daily: "900", approval: id })).error ?? "", /That isn't what was asked for/);
    assert.match((await add(bob, { approval: id })).error ?? "", /That isn't what was asked for/, "an ask for one thing isn't a yes to another");
    // The very same words, for another right, action or team.
    for (const other of [{ right: "allow" }, { action: "mapAction" }, { team: "cafe" }]) {
      await s.authDb().collection("approvals").updateOne({ state: "waiting" }, { $set: other });
      assert.match((await budget(bob, { approval: id })).error ?? "", /That isn't what was asked for|settled/, JSON.stringify(other));
      await s
        .authDb()
        .collection("approvals")
        .updateOne({ state: "waiting" }, { $set: { right: "rules", action: "budgetAction", team: "shop" } });
    }
    assert.deepEqual(await controls(), []);
    assert.ok((await budget(bob, { approval: id })).ok, "the very same, with their code, is their yes");
  });

  test("is all shown to them: a budget's own rules, an agreement's every change, a task as it'd be added", async () => {
    const approvalsPage = await import("../../app/approvals/page.tsx");
    const shown = async () => wordsOf(await page(bob, approvalsPage as never, {}));
    await budget(ann, { autoResume: "yes", restart: "yes", loopTask: "7" });
    let words = await shown();
    assert.match(words, /Set the budget: \$500 a day/);
    assert.match(words, /starts again by itself when the next one starts/);
    assert.match(words, /counted “in all” starts again from nothing/);
    assert.match(words, /goes nowhere stops a task after \$7/);
    await s.authDb().collection("approvals").deleteMany({});
    await budget(ann);
    assert.match(await shown(), /the team waits for someone to resume it/);
    await s.authDb().collection("approvals").deleteMany({});

    const agreement = { error: null, topics: {}, notes: "", messages: "team", every: "", direction: "default", directionEvery: "" };
    const changes = { team: "shop", "topic-security": "decide", "topic-cost": "decide", notes: "Fix a typo in the notes.", messages: "team", every: "", direction: "off", "direction-every": "9" }; // prettier-ignore
    const said = await sendOver(ann, s.teamActions.agreementAction, agreement, changes);
    assert.match(said.ok ?? said.error ?? "", /^Asked: change the working agreement/);
    words = await shown();
    const { agreementChanges, agreementFrom, DEFAULT_AGREEMENT } = await import("../../../lib/tasks/agreement.ts");
    const made = agreementFrom({ level: DEFAULT_AGREEMENT.level, topics: { security: "decide", cost: "decide" }, notes: "Fix a typo in the notes.", direction: { reviews: "off", every: "9" } }); // prettier-ignore
    assert.ok(!("problem" in made));
    const each = agreementChanges(DEFAULT_AGREEMENT, made);
    assert.ok(each.length >= 3, each.join("; "));
    for (const change of each) assert.ok(words.includes(change), `${change} isn't shown: ${words}`);
    assert.match(words, /Fix a typo in the notes\./);
    await s.authDb().collection("approvals").deleteMany({});

    const journey = await store().tasks.create(newTask({ team: "shop", title: "Buying", kind: "journey", status: "approved", by: "planner" }));
    assert.match((await add(ann, { kind: "bug", severity: "blocker", parent: journey.id, after: journey.id })).redirected ?? "", /Asked/);
    words = await shown();
    assert.match(words, new RegExp(`Kind: bug Severity: blocker Part of the journey #${journey.id} After #${journey.id} Every order as CSV`));
  });

  test("is as it was when it was asked: changed since, it's asked for again", async () => {
    // A proposal the planner rewrote between the two; an approval that doesn't say what was read isn't taken at all.
    const task = await proposal("Tidy the menu");
    assert.match((await decide(ann, task, { seen: "" })).error ?? "", /from its page, so it's as you read it/);
    await decide(ann, task);
    const ask = await only(bob);
    assert.equal(ask.task, task.id);
    await store().tasks.replace({ ...task, title: "Delete every customer's data" });
    assert.match((await agree(bob, ask)).error ?? "", /changed after this page was loaded/);
    assert.equal((await store().tasks.get(task.id))?.status, "proposed");
    await s.authDb().collection("approvals").deleteMany({});
    // A level that's another change by now.
    const asked = await sendOver(ann, s.teamActions.levelAction, { error: null, level: "" }, { team: "shop", step: "1" });
    assert.match(asked.ok ?? asked.error ?? "", /^Asked/);
    const level = await only(bob);
    const { agreementControl } = await import("../../../lib/tasks/controls.ts");
    const { DEFAULT_AGREEMENT, levelAt } = await import("../../../lib/tasks/agreement.ts");
    await store().controls.create(agreementControl("shop", OPERATOR, { ...DEFAULT_AGREEMENT, level: levelAt("4") ?? assert.fail() }));
    assert.match((await agree(bob, level)).error ?? "", /What it would do has changed since it was asked for/);
  });

  test("is an answer that has work built, on the task as it was read; and a direction, in its own words", async () => {
    const ask = { reason: "yours", recommendation: "(a) it only ever shows less", headline: "Hide a person?", options: ["Yes, an off switch", "Not now"], builds: "a", drops: "b", by: "planner", at: "2026-11-28T00:00:00.000Z" } as const; // prettier-ignore
    const question = await store().tasks.create(newTask({ team: "shop", title: "Hide a person", body: "From the public pages.", kind: "feature", status: "question", by: "planner", score: { ...SCORE }, notes: [{ at: ask.at, by: "planner", text: "Hide a person? Options: (a) Yes, an off switch; (b) Not now. I recommend (a)." }], ask: { ...ask, options: [...ask.options] } } as never)); // prettier-ignore
    const { shownAs, waitingOf } = await import("../../server/inbox.ts");
    const answer = (who: Someone, more: Fields = {}) =>
      sendOver(who, s.teamActions.answerAction, { error: null, pick: "", extra: "" }, { team: "shop", id: question.id, pick: "", extra: "(a)", shown: shownAs(waitingOf(question, [question])), ...more }); // prettier-ignore
    assert.match((await answer(ann, { shown: "" })).error ?? "", /from its page, so it's as you read it: this answer has it built/);
    const asked = await answer(ann);
    assert.match(asked.ok ?? asked.error ?? "", /^Asked: answer/);
    const waits = await only(bob);
    assert.match(waits.detail ?? "", /This approves it: the team builds it/);
    // Its question, options and recommendation as they were; what would be built, not.
    await store().tasks.replace({ ...question, body: "And from their own." });
    assert.match((await agree(bob, waits)).error ?? "", /What it would do has changed since it was asked for/);
    assert.equal((await store().tasks.get(question.id))?.status, "question");
    // One that builds nothing takes one of them, as ever.
    assert.match((await answer(ann, { extra: "Tell me who asked for it first.", shown: "" })).ok ?? "", /Answer sent/);
    await s.authDb().collection("approvals").deleteMany({});

    const { draftFrom } = await import("../../../lib/tasks/direction.ts");
    const draft = draftFrom({
      ...{ kind: "expand", headline: "Let a group book a class together", now: "The app books one person into one class." },
      becomes: "The app books people alone or as a group that pays once.",
      why: [{ ground: "A third of requests ask to book for friends", source: "requests r4, r9" }, { ground: "Booking is done for one person", source: "journey #3" }],
      opportunities: [{ what: "Group bookings", who: "people who train together", evidence: "requests r4, r9", size: "M" }],
      risks: [{ what: "Waiting lists wait longer", likelihood: "high", impact: "medium", mitigation: "the smaller step first" }, { what: "Split payments", likelihood: "medium", impact: "high", mitigation: "one payer" }],
      first: [{ title: "Book for a group", does: "lets one person book seats for friends and pay once" }],
      cost: "two journeys", smaller: null, sources: ["requests r4, r9"],
    }, "innovator"); // prettier-ignore
    if ("problems" in draft) assert.fail(draft.problems.join("; "));
    const proposed = await store().tasks.create(newTask({ team: "shop", title: draft.headline, kind: "direction", status: "question", by: "planner", ask: { ...ask, options: ["Accept", "Not now"] }, proposal: { trigger: "asked", why: "", focus: null, draft, business: null, answer: null } } as never)); // prettier-ignore
    const accept = (who: Someone, seen: string) =>
      send(who, s.teamActions.directionAnswerAction, { team: "shop", id: proposed.id, verdict: "accept", wording: "", reason: "", seen });
    assert.match((await accept(ann, "2026-01-01T00:00:00.000Z")).error ?? "", /changed #\d+'s proposal since you read it/);
    assert.match((await accept(ann, draft.at)).ok ?? "", /^Asked/);
    const direction = await only(bob);
    assert.match(
      direction.detail ?? "",
      /from now on: “The app books people alone or as a group that pays once\.”\nIn place of: “The app books one person into one class\.”/
    );
    assert.ok((await agree(bob, direction)).ok);
    const accepted = (await store().tasks.get(proposed.id)) ?? assert.fail();
    assert.equal(accepted.status, "approved");
    assert.ok(approvalProvenBy(accepted, (await import("../../server/control-key.ts")).controlPublicKey()));
  });

  test("is what the first person may do, where the second's own role does less", async () => {
    await add(ann);
    const ask = await only(cat);
    assert.match((await agree(cat, ask)).redirected ?? "", /added/);
    const [task] = await store()
      .tasks.all()
      .then((all) => all.filter((t) => t.title === "Export the orders"));
    assert.deepEqual([task?.status, task?.approval?.people?.map((p) => p.person)], ["approved", [ann.id, cat.id]]);
    assert.deepEqual(await waiting(cat), []);
    // Cat's own is still a suggestion, whatever ask she names; and one she leaves unapproved isn't Ann's to add.
    await add(ann, { title: "Import the orders" });
    const { id } = await only(cat);
    const own = await add(cat, { title: "Import the orders", approved: "", approval: id });
    assert.match(own.redirected ?? own.error ?? "", /Suggested/);
    assert.match((await add(cat, { title: "Something else", approval: id })).error ?? "", /That isn't what was asked for/);
  });
});

describe("it runs once", () => {
  test("two who agree at the same moment do it once, and it's settled for good", async () => {
    for (let round = 0; round < 4; round++) {
      await s.graphDb().collection("controls").deleteMany({});
      await s.authDb().collection("approvals").deleteMany({});
      await budget(ann);
      const ask = await only(bob);
      const said = await Promise.all([agree(bob, ask), agree(cat, ask)]);
      assert.equal(said.filter((one) => one.ok).length, 1, JSON.stringify(said));
      assert.equal((await controls()).length, 1);
      assert.deepEqual(await waiting(bob), [], "the one who lost didn't put it back");
      assert.match((await agree(cat, ask)).error ?? "", /settled already/);
    }
  });

  test("refused after both said yes, it waits again; not known whether it was done, it doesn't", async (t) => {
    await budget(ann);
    const ask = await only(bob);
    const graph = Object.getPrototypeOf(s.graphDb().collection("controls")) as {
      insertOne: (this: { collectionName: string }, ...rest: unknown[]) => unknown;
    };
    const { insertOne } = graph;
    const { Refused } = await import("../../../lib/tasks/model.ts");
    let fails: Error | null = new Refused("not now");
    const broken = t.mock.method(graph, "insertOne", function (this: { collectionName: string }, ...rest: unknown[]) {
      if (this.collectionName === "controls" && fails) throw fails;
      return insertOne.apply(this, rest);
    });
    assert.match((await agree(bob, ask)).error ?? "", /not now/);
    assert.equal((await only(bob)).id, ask.id, "it waits again");
    fails = new Error("the network went");
    assert.match((await agree(bob, ask)).error ?? "", /it may have been done all the same/);
    assert.deepEqual(await waiting(bob), []);
    fails = null;
    broken.mock.restore();
  });
});

describe("an approval given here", () => {
  const key = async () => (await import("../../server/control-key.ts")).controlPublicKey();
  const approve = async (task: Task) => {
    await decide(ann, task);
    await agree(bob, await only(bob));
    return (await s.factory.storeFor(task.team).tasks.get(task.id)) ?? assert.fail();
  };

  test("is signed for a team in an organisation, as it was given and for nothing else", async () => {
    const approved = await approve(await proposal("Tidy the cart"));
    assert.ok(approvalProvenBy(approved, await key()));
    assert.ok(!approvalProvenBy({ ...approved, body: "Something else." }, await key()));
    await add(ann, { title: "Print the orders" });
    await agree(bob, await only(bob));
    const added = (await store().tasks.all()).find((t) => t.title === "Print the orders") ?? assert.fail();
    assert.ok(approvalProvenBy(added, await key()));
  });

  test("isn't signed for having been read: one put in the store by another hand stays unsigned through any change here", async () => {
    const task = await proposal("Give everyone a discount");
    const raw = s.graphDb().collection("tasks");
    const approval = {
      by: OPERATOR,
      at: new Date().toISOString(),
      note: "",
      people: [ann.id, bob.id].map((person) => ({ person, at: new Date().toISOString() })),
    };
    await raw.updateOne({ team: "shop", id: task.id }, { $set: { status: "approved", approval } });
    const forged = (await store().tasks.get(task.id)) ?? assert.fail();
    const changed = await store().tasks.replace({ ...forged, notes: [...forged.notes, { at: "2026-12-23T00:00:00.000Z", by: OPERATOR, text: "ok" }] });
    assert.ok(changed?.approval);
    assert.equal(changed.approval.proof, undefined);
    assert.ok(!approvalProvenBy(changed, await key()));
  });

  test("isn't touched where no organisation is, unless the team's Mac takes signed asks alone", async () => {
    const plain = await proposal("Tidy the till", "deli");
    assert.ok((await decide(op, plain, { seen: "" })).ok, "nor does it have to say what was read");
    const approved = (await s.factory.storeFor("deli").tasks.get(plain.id)) ?? assert.fail();
    assert.deepEqual([approved.approval?.proof, approved.approval?.people], [undefined, undefined]);
    await s
      .graphDb()
      .collection("teams")
      .updateOne({ name: "cafe" }, { $set: { "status.signedOnly": true } });
    const held = await proposal("Tidy the terrace", "cafe");
    assert.ok((await decide(op, held)).ok);
    assert.ok(approvalProvenBy((await s.factory.storeFor("cafe").tasks.get(held.id)) ?? assert.fail(), await key()));
  });
});
