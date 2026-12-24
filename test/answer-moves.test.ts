// An answer that takes the option marked as building the task, or as dropping it, moves the task itself
// (lib/tasks/answer.ts): nothing waits for the planner's turn, and the operator's yes to work only they may approve is
// their approval.
import { a6g, baseTeam, fakeKeychain, makeRepo, tmp } from "./helpers.ts";
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { join } from "node:path";
import { relayAnswers } from "../lib/answers.ts";
import { takeSignedOnly } from "../lib/app.ts";
import type { RegistryEntry } from "../lib/paths.ts";
import { answer, answerOutcome, answersSince, decisionsMessage, decisionsSince, optionTaken, settleAnswered } from "../lib/tasks/answer.ts";
import { decide } from "../lib/tasks/decide.ts";
import { fileStore } from "../lib/tasks/files.ts";
import { type ApprovalRules, type Ask, askRefusal, newTask, nowIso, OPERATOR, type Score, type Status, type Task, withEvent } from "../lib/tasks/model.ts";
import { storeOver } from "../lib/tasks/mongo.ts";
import { storeUri } from "../lib/tasks/mongoUri.ts";
import { type Store, update } from "../lib/tasks/store.ts";
import { MongoClient } from "./fake-driver.ts";

const SCORE: Score = { pain: 1, reach: 1, revenue: 1, wow: 1, distribution: 1, leverage: 1, urgency: 1, risk: 1, confidence: "asks", size: "S", why: "w" };
const ASK: Ask = {
  reason: "what donors see of a person is yours",
  recommendation: "(a) it only ever shows less of a person",
  headline: "Let staff take a person off the public pages?",
  options: ["Yes, an off switch staff can undo", "Count first", "Not now"],
  builds: "a",
  drops: "c",
  by: "planner",
  at: "2026-11-28T00:00:00.000Z",
};

async function graph() {
  const run = tmp("a6g-run-");
  const store = fileStore(run, "fixture");
  const add = (title: string, status: Status = "question", fields: Partial<Task> = {}) =>
    store.tasks.create(newTask({ team: "fixture", title, kind: "feature", status, by: "planner", score: SCORE, ask: ASK, ...fields }));
  return { run, store, add };
}

describe("the option an answer takes", () => {
  test("the recommendation as it stood, a letter, or an option's own words; never an answer that says more", () => {
    const taken = (text: string, took?: "recommendation") => optionTaken(ASK, { text, ...(took ? { took } : {}) });
    assert.equal(taken("Go with your recommendation: (a) it only ever shows less of a person", "recommendation"), "a");
    for (const text of ["b", "B", "(b)", "(b).", "b.", " (b) Count first. ", "(b) count first", "Count first", "count first."])
      assert.equal(taken(text), "b", text);
    for (const text of [
      "(b) but only for the pilot",
      "a and c",
      "Yes",
      "(a) Yes, an off switch staff can undo, and tell the person",
      "(d)",
      "A good idea, but count first",
      "",
    ])
      assert.equal(taken(text), null, text);
    // The recommendation names an option the ask doesn't have, or the ask has no options: nothing is taken.
    assert.equal(optionTaken({ ...ASK, recommendation: "(e) something else" }, { text: "x", took: "recommendation" }), null);
    assert.equal(optionTaken({ recommendation: "build it" }, { text: "x", took: "recommendation" }), null);
  });

  test("what it does to the task: build, drop, or nothing by itself", () => {
    const q = { status: "question", kind: "feature", ask: ASK } as const;
    assert.equal(answerOutcome(q, { text: "", took: "recommendation" }), "build");
    assert.equal(answerOutcome(q, { text: "(c)" }), "drop");
    assert.equal(answerOutcome(q, { text: "(b)" }), null, "an option that is neither");
    assert.equal(answerOutcome(q, { text: "(a) and tell the person first" }), null, "their own words are the planner's to read");
    assert.equal(answerOutcome({ ...q, ask: { ...ASK, builds: undefined, drops: undefined } as never }, { text: "(a)" }), null, "nothing marked");
    assert.equal(answerOutcome({ ...q, status: "blocked" }, { text: "(a)" }), null, "blocked work is answered in words");
    assert.equal(answerOutcome({ ...q, kind: "design" }, { text: "(a)" }), null, "the design check-in is answered, never approved");
  });

  test("the marks name options of the ask, one each", () => {
    const ask = (marks: Partial<Ask>) => askRefusal({ ...ASK, builds: undefined, drops: undefined, ...marks } as never, "planner");
    assert.equal(ask({ builds: "a", drops: "c" }), null);
    assert.equal(ask({}), null, "the model takes an ask without marks: the commands ask the team for them");
    assert.match(ask({ builds: "d" }) ?? "", /--builds takes one option's letter, a to c/);
    assert.match(ask({ drops: "yes" }) ?? "", /--drops takes one option's letter, a to c/);
    assert.match(ask({ builds: "b", drops: "b" }) ?? "", /can't both build the task and drop it/);
    assert.match(ask({ builds: "a", options: [] }) ?? "", /--builds names one of the options: give them first/);
    assert.match(
      askRefusal({ reason: "mine", recommendation: "", builds: "a" }, OPERATOR) ?? "",
      /--builds names one of the options/,
      "the operator's own too"
    );
  });
});

describe("an answer that moves the task", () => {
  test("taking the option that builds it approves it, as the operator's approval, in the same write", async () => {
    const { store, add } = await graph();
    const q = await add("Take a person off the public pages");
    const held: string[] = [];
    const answered = await answer(store, q.id, { who: OPERATOR, text: "", recommended: true, held: (why) => held.push(why) });
    assert.equal(answered.status, "approved");
    assert.equal(answered.version, q.version + 1, "one write");
    assert.equal(answered.ask, null);
    assert.deepEqual([answered.approval?.by, answered.approval?.note], [OPERATOR, "Go with your recommendation: (a) it only ever shows less of a person"]);
    assert.deepEqual(
      answered.notes.map((n) => [n.by, n.kind, n.took]),
      [[OPERATOR, "answer", "recommendation"]],
      "the answer stays on the task as theirs"
    );
    assert.deepEqual(
      answered.history.slice(-2).map((e) => e.what),
      [
        "answered: Go with your recommendation: (a) it only ever shows less of a person",
        "question → approved: their answer took (a) Yes, an off switch staff can undo, which builds it as written",
      ]
    );
    assert.deepEqual(held, []);
    // A letter, or the web app's words for a choice, do the same.
    assert.equal((await answer(store, (await add("Two")).id, { who: OPERATOR, text: "a" })).status, "approved");
    assert.equal((await answer(store, (await add("Three")).id, { who: OPERATOR, text: "(a) Yes, an off switch staff can undo." })).status, "approved");
  });

  test("taking the option that drops it rejects it; any other answer leaves it for the planner", async () => {
    const { store, add } = await graph();
    const dropped = await answer(store, (await add("One")).id, { who: OPERATOR, text: "(c) Not now." });
    assert.equal(dropped.status, "rejected");
    assert.equal(dropped.history.at(-1)?.what, "question → rejected: their answer took (c) Not now, which drops it");
    for (const text of ["(b)", "(a) but only at the pilot shelter", "Ask the shelters first."]) {
      const left = await answer(store, (await add(text)).id, { who: OPERATOR, text });
      assert.equal(left.status, "question", text);
      assert.equal(left.ask?.builds, "a", "the ask stays as it was");
    }
    // Nothing marked: as before, whatever is taken.
    const plain = await add("Unmarked", "question", { ask: { ...ASK, builds: undefined, drops: undefined } as never });
    assert.equal((await answer(store, plain.id, { who: OPERATOR, text: "", recommended: true })).status, "question");
  });

  test("work only the operator may approve is approved by their answer: no round back through the approver", async () => {
    const { store, add } = await graph();
    const approval: ApprovalRules = { mode: "thresholds", maxSize: "M", findings: "planner", stakeholders: "screened" };
    // A stakeholder's words, screened risky: the approver can only send it up.
    const risky = await add("Sizes for boots", "proposed", {
      ask: null,
      request: "r5",
      screen: { verdict: "risky", by: "planner", at: "2026-11-28T00:00:00.000Z", note: "a fact close to gender, sent outside Canada" },
    });
    await assert.rejects(decide(store, risky.id, "approve", { who: "approver", approval }), /was screened risky .* the operator decides it/);
    const up = { who: "approver", approval, text: "screened risky", headline: "Ask which sizes a person wears?" } as const;
    await assert.rejects(
      decide(store, risky.id, "escalate", { ...up, recommendation: "build it" }),
      /this one is the operator's to approve \(work screened risky is the operator's to approve\): put the choice to them as options, and say which approves it/
    );
    const options = ["Yes, used only to find the item", "Show it to donors too", "Not now"];
    await assert.rejects(
      decide(store, risky.id, "escalate", { ...up, recommendation: "(a) the item fits", options }),
      /say which option builds this task as it is written now/
    );
    const asked = await decide(store, risky.id, "escalate", {
      ...up,
      recommendation: "(a) the item fits",
      options,
      builds: "a",
      drops: "c",
      marked: true,
    });
    assert.deepEqual([asked.status, asked.ask?.builds, asked.ask?.drops], ["question", "a", "c"]);
    const answered = await answer(store, risky.id, { who: OPERATOR, text: "", recommended: true, approval });
    assert.deepEqual([answered.status, answered.approval?.by], ["approved", OPERATOR]);
    // The approver's own call (no approval rule keeps it from them) may still be an open question, or say none builds it.
    const open = await add("A new area", "proposed", { ask: null });
    assert.equal((await decide(store, open.id, "escalate", { ...up, text: "a new area", recommendation: "later" })).status, "question");
    const none = await add("Another", "proposed", { ask: null });
    const unmarked = await decide(store, none.id, "escalate", {
      ...up,
      text: "scope",
      recommendation: "(b) wait",
      options: ["Now", "Wait"],
      marked: true,
    });
    assert.equal(unmarked.ask?.builds, undefined);
  });

  test("an approval the rules refuse leaves the answer for the planner, and says why", async () => {
    const { store, add } = await graph();
    const unscored = await add("Never scored", "question", { score: null });
    const held: string[] = [];
    const answered = await answer(store, unscored.id, { who: OPERATOR, text: "(a)", held: (why) => held.push(why) });
    assert.equal(answered.status, "question");
    assert.equal(answered.notes.at(-1)?.kind, "answer", "the answer is recorded all the same");
    assert.match(held.join(), /isn't scored yet/);
  });

  test("the planner hears of the move as the operator's decision, with what to do about the answer", async () => {
    const { store, add } = await graph();
    const moved = await answer(store, (await add("Moved")).id, { who: OPERATOR, text: "", recommended: true });
    const left = await answer(store, (await add("Left")).id, { who: OPERATOR, text: "(b)" });
    const all = await store.tasks.all();
    assert.deepEqual(
      answersSince(all, "").map((a) => a.task.id),
      [left.id],
      "only the answer still waiting goes as an answer"
    );
    const decided = decisionsSince(all, "");
    assert.deepEqual(
      decided.map((d) => [d.task.id, d.what]),
      [[moved.id, "question → approved: their answer took (a) Yes, an off switch staff can undo, which builds it as written"]]
    );
    assert.match(decisionsMessage(decided), /One that says "their answer took" was a question they answered: .* add it to \.a6g\/decisions\.md/);
  });
});

describe("an answer given through an app from before 0.8.23", () => {
  const entry = (run: string): RegistryEntry =>
    ({ name: "fixture", run, tasks: { store: "files", database: "a6g", lead: null }, worker: false }) as RegistryEntry;
  // As that app's answer left a task: the note and its event, and the task where it was.
  const answeredOld = (store: Store, id: string, text: string, took?: "recommendation") =>
    update(store.tasks, id, (t) =>
      withEvent(
        { ...t, notes: [...t.notes, { at: nowIso(), by: OPERATOR, text, kind: "answer", ...(took ? { took } : {}) }] },
        OPERATOR,
        `answered: ${text}`
      )
    );

  test("the watchdog moves the task before the planner hears, and the planner hears of the decision", async () => {
    const { run, store, add } = await graph();
    const yes = await add("Hide a person");
    const other = await add("Something else");
    const unscored = await add("Never scored", "question", { score: null });
    await answeredOld(store, yes.id, "Go with your recommendation: (a) it only ever shows less of a person", "recommendation");
    await answeredOld(store, other.id, "(b) Count first.");
    await answeredOld(store, unscored.id, "(a)");
    const told: string[] = [];
    const logs: string[] = [];
    const relay = () =>
      relayAnswers(
        entry(run),
        (text) => told.push(text) > 0,
        (t) => logs.push(t),
        (t) => logs.push(t)
      );
    await relay();
    assert.deepEqual([(await store.tasks.get(yes.id))?.status, (await store.tasks.get(yes.id))?.approval?.by], ["approved", OPERATOR]);
    assert.equal((await store.tasks.get(other.id))?.status, "question", "an option that moves nothing stays for the planner");
    assert.equal((await store.tasks.get(unscored.id))?.status, "question", "and so does one the rules won't approve yet");
    assert.match(logs.join("\n"), new RegExp(`#${yes.id}: the operator's answer approved it \\(question → approved: their answer took \\(a\\)`));
    assert.equal(told.length, 2, "one message of answers, one of decisions");
    assert.match(told[0] ?? "", /The operator answered what waits on them:/);
    assert.match(told[0] ?? "", /Something else/);
    assert.match(told[0] ?? "", /Never scored/);
    assert.doesNotMatch(told[0] ?? "", /Hide a person/);
    assert.match(told[1] ?? "", /The operator decided on what waited for them:\n\n1\. #\d+ "Hide a person": question → approved: their answer took \(a\)/);
    // Once: the next run tells nobody anything, and tries no move again.
    const version = (await store.tasks.get(unscored.id))?.version;
    await relay();
    assert.equal(told.length, 2);
    assert.equal((await store.tasks.get(unscored.id))?.version, version);
  });

  test("on a Mac that takes only signed asks it stays with the planner: an answer anyone may write is no approval", async () => {
    fakeKeychain();
    const uri = `mongodb://fake${join(tmp("a6g-db-"), "graph.json")}`;
    storeUri(uri);
    const tasks = { store: "mongo" as const, database: "a6g", lead: null };
    const inStore = async <R>(work: (store: Store) => Promise<R>): Promise<R> => {
      const client = await new MongoClient(uri).connect();
      const done = await work(storeOver(client, { name: "fixture", tasks }));
      await client.close();
      return done;
    };
    await inStore(async (store) => {
      const fields = { team: "fixture", kind: "feature", status: "question", by: "planner", score: SCORE, ask: ASK } as const;
      const { id } = await store.tasks.create(newTask({ ...fields, title: "Hide a person" }));
      await answeredOld(store, id, "(a)");
    });
    const relay = async () => {
      const told: string[] = [];
      const problems: string[] = [];
      const to = { ...entry(tmp("a6g-run-")), tasks } as RegistryEntry;
      await relayAnswers(to, (text) => told.push(text) > 0, () => {}, (t) => problems.push(t)); // prettier-ignore
      assert.deepEqual(problems, []);
      return { told, status: await inStore(async (store) => (await store.tasks.get("1"))?.status) };
    };
    takeSignedOnly(true);
    try {
      const { told, status } = await relay();
      assert.equal(status, "question");
      assert.match(told.join(), /The operator answered what waits on them:[\s\S]*Hide a person/);
    } finally {
      takeSignedOnly(false);
    }
    assert.equal((await relay()).status, "approved");
  });

  test("settling is by the question's latest answer, and only while it still waits", async () => {
    const { store, add } = await graph();
    const q = await add("Hide a person");
    await answeredOld(store, q.id, "(a)");
    await answeredOld(store, q.id, "Wait: count first after all.");
    assert.equal(await settleAnswered(store, q.id), null, "their later words stand");
    const moved = await add("Moved on", "proposed", { ask: null });
    assert.equal(await settleAnswered(store, moved.id), null);
    assert.equal(await settleAnswered(store, "999"), null);
  });
});

describe("a6g task: questions that say what their options do", () => {
  const team = baseTeam({ roles: { planner: {}, builder: { limit: 1 }, approver: { limit: 1 } } });
  function setup() {
    const home = makeRepo(team);
    const run = tmp("a6g-run-");
    const as = (role: string | null) => ({
      cwd: home,
      env: role ? { A6G_HOME_DIR: home, A6G_TEAM: "fixture", A6G_ROLE: role, A6G_RUN: run } : { A6G_RUN: run },
    });
    return { as, store: () => fileStore(run, "fixture") };
  }
  const SCORED = [
    "--pain",
    "3",
    "--reach",
    "2",
    "--revenue",
    "1",
    "--wow",
    "2",
    "--distribution",
    "1",
    "--leverage",
    "2",
    "--urgency",
    "1",
    "--risk",
    "0",
  ];
  const GATE = ["--asked", "the operator", "--simplify", "nothing", "--simplest", "one switch", "--headline", "Let staff hide a person who has moved on?"];
  const question = (id: string) => [
    "task",
    "status",
    id,
    "question",
    "--reason",
    "what donors see of a person is the operator's",
    "--headline",
    "Let staff take a person off the public pages?",
    "--options",
    "Yes, an off switch | Count first | Not now",
    "--recommend",
    "(a) it only ever shows less",
    "--topic",
    "privacy",
    "--stakes",
    "medium",
    "--confidence",
    "medium",
  ];

  test("the planner marks them, show says what an answer does, and the operator's answer moves the task", async () => {
    const { as, store } = setup();
    for (const title of ["Hide a person", "Another", "A third"]) {
      await a6g(["task", "add", title], as("planner"));
      const id = String((await store().tasks.all()).length);
      await a6g(["task", "score", id, ...SCORED, ...GATE, "--confidence", "data", "--size", "S", "--why", "x"], as("planner"));
    }
    assert.match((await a6g(question("1"), as("planner"))).out, /say which option builds this task as it is written now/);
    assert.match((await a6g([...question("1"), "--builds", "d"], as("planner"))).out, /--builds takes one option's letter, a to c/);
    assert.match((await a6g([...question("1"), "--builds", "a", "--drops", "a"], as("planner"))).out, /can't both build the task and drop it/);
    assert.equal((await store().tasks.get("1"))?.status, "proposed", "refused, nothing moved");
    const raised = await a6g([...question("1"), "--builds", "a", "--drops", "(c)"], as("planner"));
    assert.equal(raised.code, 0, raised.out);
    assert.deepEqual([(await store().tasks.get("1"))?.ask?.builds, (await store().tasks.get("1"))?.ask?.drops], ["a", "c"]);
    const shown = (await a6g(["task", "show", "1"], as(null))).out;
    assert.match(
      shown,
      / {2}\(a\) Yes, an off switch {2}\[builds it as written: an answer that takes it approves the task at once\]\n {2}\(b\) Count first\n {2}\(c\) Not now {2}\[drops it: an answer that takes it rejects the task\]/
    );

    const answered = await a6g(["task", "answer", "1", "--recommended"], as(null));
    assert.match(
      answered.out,
      /task 1: answered with the team's recommendation \(\(a\) it only ever shows less\)\. Approved, as your answer takes the option that builds it as written: it's ready for a builder now/
    );
    assert.deepEqual([(await store().tasks.get("1"))?.status, (await store().tasks.get("1"))?.approval?.by], ["approved", OPERATOR]);
    assert.match((await a6g(["task", "list", "--claimable"], as("builder"))).out, /^#1 /m, "a builder can take it without anyone's turn between");

    await a6g([...question("2"), "--builds", "a", "--drops", "c"], as("planner"));
    assert.match((await a6g(["task", "answer", "2", "c"], as(null))).out, /task 2: answered\. Rejected, as your answer takes the option that drops it/);
    assert.equal((await store().tasks.get("2"))?.status, "rejected");

    await a6g([...question("3"), "--builds", "none"], as("planner"));
    assert.equal((await store().tasks.get("3"))?.ask?.builds, undefined);
    assert.match((await a6g(["task", "answer", "3", "--recommended"], as(null))).out, /The planner hears within a minute and moves it on\.$/m);
    assert.equal((await store().tasks.get("3"))?.status, "question");
  });

  test("the marks are a question's: not a block's, and set again with the ask", async () => {
    const { as, store } = setup();
    await a6g(["task", "add", "Needs a key"], as("planner"));
    const block = [
      "task",
      "status",
      "1",
      "blocked",
      "--reason",
      "only they hold the key",
      "--headline",
      "Add the key?",
      "--recommend",
      "(a) add it",
      "--options",
      "Add it | Not now",
    ];
    assert.match((await a6g([...block, "--builds", "a"], as("planner"))).out, /--builds and --drops say what a question's options do to the task/);
    assert.equal((await a6g(block, as("planner"))).code, 0);
    const again = [
      "task",
      "ask",
      "1",
      "--reason",
      "only they hold the key",
      "--headline",
      "Add the key?",
      "--recommend",
      "(a) add it",
      "--options",
      "Add it | Not now",
    ];
    assert.match((await a6g([...again, "--builds", "a"], as("planner"))).out, /a blocked task is answered in words/);
    assert.equal((await a6g(again, as("planner"))).code, 0);
    assert.equal((await store().tasks.get("1"))?.status, "blocked");
    // The operator raising a question to themselves marks nothing.
    await a6g(["task", "add", "Mine"], as("planner"));
    assert.equal((await a6g(["task", "status", "2", "question", "--reason", "I want to think about it"], as(null))).code, 0);
  });
});
