// Principles: what the operator confirms with an answer, so the team settles the next question like it without asking
// (lib/tasks/principles.ts). Confirmed as the team wrote it or in the operator's words; in force until they withdraw
// it or overturn a decision that followed it; and what lets a council's seats settle a guarded question.
import { a6g, baseTeam, makeRepo, tmp } from "./helpers.ts";
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { RawTeam } from "../lib/config.ts";
import type { DecisionRecord } from "../lib/tasks/decisions.ts";
import { fileStore } from "../lib/tasks/files.ts";
import { answer } from "../lib/tasks/answer.ts";
import { newTask, type Note, OPERATOR, type Task } from "../lib/tasks/model.ts";
import { agreementContext } from "../lib/tasks/ops.ts";
import { confirmedPrinciple, followed, principleLines, principlesInForce, principlesOf } from "../lib/tasks/principles.ts";

function setup(raw: RawTeam = baseTeam({ board: "tasks", roles: { planner: {}, builder: {}, reviewer: {}, approver: {}, councillor: {} } })) {
  const home = makeRepo(raw);
  const run = tmp("a6g-run-");
  const as = (role: string | null) => ({
    cwd: home,
    env: role ? { A6G_HOME_DIR: home, A6G_TEAM: "fixture", A6G_ROLE: role, A6G_RUN: run } : { A6G_RUN: run },
  });
  const store = () => fileStore(run, "fixture");
  const task = async (id = "1"): Promise<Task> => (await store().tasks.get(id)) as Task;
  return { as, store, task };
}

const answered = (id: string, note: Partial<Note>): Task => ({
  ...newTask({ team: "fixture", title: `Question ${id}`, kind: "feature", status: "question", by: "planner" }),
  id,
  version: 1,
  notes: [{ at: "2026-11-30T10:00:00.000Z", by: "operator", text: "Go with your recommendation: (b) count first", kind: "answer", ...note }],
});
// A decision a council settled on (b), one of its seats resting its first choice on `follows`: (b), or with `lost`
// the option that wasn't settled on (the lead planner decided a split the other way).
const settledBy = (id: string, follows: string, review: DecisionRecord["review"] = null, lost = false): DecisionRecord =>
  ({
    id,
    at: "2026-11-30T12:00:00.000Z",
    review,
    council: {
      outcome: {
        result: "settled",
        recommended: "b",
        ...(lost ? { led: "under the operator's yours-only agreement the lead planner decides on the council's ranking" } : {}),
      },
      opinions: [
        { seat: "risk", follows, scores: lost ? { a: 9, b: 2 } : { a: 2, b: 9 } },
        { seat: "user", keeps: "nothing changes", scores: { a: 2, b: 9 } },
      ],
    },
  }) as unknown as DecisionRecord;
const OVERTURNED = { verdict: "overturned", note: "No: ask me about this one", by: "operator", at: "2026-11-30T13:00:00.000Z", control: "k9" } as const;

describe("a principle", () => {
  const COUNT = "What the pilot hasn't shown is counted before it's built";

  test("is what an answer confirmed, named for its task, and in force until it's withdrawn or a decision that followed it is overturned", () => {
    const tasks = [
      answered("12", { principle: COUNT, topic: "product" }),
      answered("7", { principle: "A person's page is read only by their own charity's staff", topic: "privacy", at: "2026-11-29T09:00:00.000Z" }),
      answered("3", {}),
    ];
    assert.deepEqual(
      principlesOf(tasks).map((p) => [p.id, p.topic, p.task, p.ended ?? null]),
      [
        ["p7", "privacy", "7", null],
        ["p12", "product", "12", null],
      ],
      "oldest first; an answer that confirmed none has none"
    );
    assert.deepEqual(principleLines(principlesOf(tasks)), [
      "  p7 (privacy): A person's page is read only by their own charity's staff",
      `  p12 (product): ${COUNT}`,
    ]);
    // A decision that followed it, reviewed and agreed, changes nothing; overturned, it ends the principle.
    assert.equal(followed(settledBy("d1", "p12"), "p12"), true);
    assert.equal(followed(settledBy("d1", "p12"), "p7"), false);
    // A seat that followed it to the option that lost didn't have it followed by the decision: overturning that
    // decision sides with the principle, and leaves it in force.
    assert.equal(followed(settledBy("d1", "p12", null, true), "p12"), false);
    assert.deepEqual(
      principlesInForce(tasks, [settledBy("d1", "p12", OVERTURNED, true)]).map((p) => p.id),
      ["p7", "p12"]
    );
    assert.deepEqual(
      principlesInForce(tasks, [settledBy("d1", "p12")]).map((p) => p.id),
      ["p7", "p12"]
    );
    const undone = principlesOf(tasks, [settledBy("d1", "p12", OVERTURNED)]);
    assert.deepEqual(
      undone.map((p) => [p.id, p.ended ?? null]),
      [
        ["p7", null],
        ["p12", "the operator overturned d1, which followed it"],
      ]
    );
    assert.deepEqual(
      principlesInForce(tasks, [settledBy("d1", "p12", OVERTURNED)]).map((p) => p.id),
      ["p7"]
    );
    // A decision the planner recorded by a principle names it in what it follows from: overturned, it ends it too.
    const recorded = (because: string): DecisionRecord =>
      ({ id: "d2", at: "2026-11-30T12:00:00.000Z", review: OVERTURNED, because }) as unknown as DecisionRecord;
    assert.equal(followed(recorded("p12: what the pilot hasn't shown is counted first"), "p12"), true);
    assert.equal(followed(recorded("the direction, and p123"), "p12"), false);
    assert.equal(followed(recorded("step-p12 of the plan"), "p12"), false);
    assert.equal(
      principlesOf(tasks, [recorded("It's what p12 says.")]).find((p) => p.id === "p12")?.ended,
      "the operator overturned d2, which followed it"
    );
    // One the operator overturned before this principle was confirmed says nothing about it.
    const earlier = { ...settledBy("d0", "p12", OVERTURNED), at: "2026-11-01T00:00:00.000Z" } as DecisionRecord;
    assert.equal(principlesOf(tasks, [earlier]).find((p) => p.id === "p12")?.ended, undefined);
    // Withdrawn.
    const withdrawn = principlesOf([answered("12", { principle: COUNT, withdrawn: "2026-12-01T08:00:00.000Z" })]);
    assert.equal(withdrawn[0]?.ended, "the operator withdrew it on 2026-12-01");
  });

  test("is confirmed as the team wrote it, with its recommendation, or in the operator's own words", () => {
    assert.equal(confirmedPrinciple(undefined, COUNT, true), null);
    assert.equal(confirmedPrinciple(true, ` ${COUNT} `, true), COUNT);
    assert.equal(confirmedPrinciple("  Count   first, always ", COUNT, false), "Count first, always");
    assert.throws(() => confirmedPrinciple(true, undefined, true), /the team gave no principle with this question: say it in your own words/);
    assert.throws(() => confirmedPrinciple(true, COUNT, false), /the team's principle goes with its recommendation/);
    assert.throws(() => confirmedPrinciple(" ", COUNT, true), /say the principle in a line/);
    assert.throws(() => confirmedPrinciple("x".repeat(201), COUNT, true), /keep the principle to 200 characters \(it's 201\)/);
  });

  test("is in the planner's context each wake, with what to do with it", () => {
    const context = agreementContext(
      [],
      [],
      { technical: true, council: true },
      { principles: principlesOf([answered("12", { principle: COUNT, topic: "product" })]) }
    );
    assert.match(
      context,
      /Principles the operator confirmed \(a6g principle list\)\. A question one of them plainly covers isn't a new question: decide it as it says and record it, naming it; on the council, a seat rests its choice on it \(--follows\)\.\n {2}p12 \(product\): What the pilot hasn't shown is counted before it's built/
    );
    assert.doesNotMatch(agreementContext([], [], { technical: true, council: true }), /Principles the operator confirmed/);
  });
});

describe("a6g principle", () => {
  const QUESTION = (id: string, ...more: string[]): string[] => [
    "task",
    "status",
    id,
    "question",
    "--topic",
    "privacy",
    "--stakes",
    "medium",
    "--confidence",
    "low",
    "--headline",
    "Who reads a person's page?",
    "--options",
    "Only their own charity's staff | Any charity's staff",
    "--builds",
    "none",
    "--recommend",
    "(a) it's what they were told when they signed up",
    "--reason",
    "It decides who can read what a person asked for.",
    ...more,
  ];
  const PAGE = "A person's page is read only by the staff of their own charity";

  test("an answer confirms the principle a question carries, or the operator's own; they list them and withdraw one", async () => {
    // A team with no council: its planner asks the operator directly.
    const { as, task, store } = setup(baseTeam({ board: "tasks", roles: { planner: {}, builder: {}, reviewer: {}, approver: {} } }));
    assert.match((await a6g(["principle", "list"], as(null))).out, /^no principles yet: one is confirmed with an answer/);
    await a6g(["task", "add", "A person's page"], as("planner"));
    assert.match((await a6g(QUESTION("1", "--principle", "x".repeat(201)), as("planner"))).out, /the principle is 201 characters: keep it to 200/);
    assert.equal((await a6g(QUESTION("1", "--principle", PAGE), as("planner"))).code, 0);
    assert.equal((await task()).ask?.principle, PAGE);
    assert.match(
      (await a6g(["task", "show", "1"], as("planner"))).out,
      /\nthe principle that would settle it and others like it: A person's page is read only by the staff of their own charity\n/
    );
    // The team's principle goes with its recommendation; with an answer of their own, the operator says theirs.
    assert.match(
      (await a6g(["task", "answer", "1", "(b) any charity's staff", "--principle"], as(null))).out,
      /the team's principle goes with its recommendation: with an answer of your own, say the principle in your own words/
    );
    // The team's principle is confirmed as it was read: one changed since the page was drawn is refused, unread.
    await assert.rejects(
      answer(store(), "1", { who: OPERATOR, text: "", recommended: true, principle: true, principleSeen: "Anyone's page is read by any staff" }),
      /the team changed the principle on #1 since you read it: read it again, then answer/
    );
    assert.equal(
      (await task()).notes.some((n) => n.kind === "answer"),
      false
    );
    const yes = await a6g(["task", "answer", "1", "--recommended", "--principle"], as(null));
    assert.equal(yes.code, 0, yes.out);
    assert.match(
      yes.out,
      /\nConfirmed as principle p1: A person's page is read only by the staff of their own charity\nThe team decides the next question it covers itself/
    );
    const note = (await task()).notes.at(-1);
    assert.deepEqual([note?.kind, note?.took, note?.topic, note?.principle], ["answer", "recommendation", "privacy", PAGE]);
    assert.match((await task()).history.at(-1)?.what ?? "", /^answered: Go with your recommendation: .*; confirmed the principle p1$/);
    // In their own words, on a question that carried none.
    await a6g(["task", "add", "Who reads a person's requests"], as("planner"));
    assert.equal((await a6g(QUESTION("2"), as("planner"))).code, 0);
    assert.match((await a6g(["task", "answer", "2", "--recommended", "--principle"], as(null))).out, /the team gave no principle with this question/);
    assert.equal((await a6g(["task", "answer", "2", "(a)", "--principle", "Requests are read like the page they're on"], as(null))).code, 0);
    const listed = await a6g(["principle", "list"], as("planner"));
    assert.match(
      listed.out,
      /^p1 {5}privacy · from #1, \d{4}-\d\d-\d\d\n {7}A person's page is read only by the staff of their own charity\np2 {5}privacy · from #2, .*\n {7}Requests are read like the page they're on\n$/
    );
    assert.equal(JSON.parse((await a6g(["principle", "list", "--json"], as(null))).out).length, 2);
    // Only the operator withdraws one; what's withdrawn is no longer in force, and says why.
    assert.match((await a6g(["principle", "withdraw", "p1"], as("planner"))).out, /only the operator withdraws a principle they confirmed/);
    assert.match((await a6g(["principle", "withdraw", "the first"], as(null))).out, /a principle is named p<the task it came from>/);
    assert.match((await a6g(["principle", "withdraw", "p9"], as(null))).out, /no principle p9/);
    const gone = await a6g(["principle", "withdraw", "p1"], as(null));
    assert.equal(gone.code, 0, gone.out);
    assert.match(gone.out, /^p1 withdrawn: the team no longer decides by "A person's page is read only by the staff of their own charity"/);
    assert.match((await a6g(["principle", "withdraw", "p1"], as(null))).out, /p1 isn't in force any more: the operator withdrew it on/);
    assert.match((await a6g(["principle", "list"], as(null))).out, /^p2 /);
    assert.match((await a6g(["principle", "list", "--all"], as(null))).out, /^p1 .* · ended: the operator withdrew it on \d{4}-\d\d-\d\d\n/);
    assert.match((await a6g(["principle", "list", "--sev", "x"], as(null))).out, /a6g principle list takes --all, --json, not --sev/);
    assert.match((await a6g(["principle", "help"], as(null))).out, /^usage: a6g principle <command>/);
  });

  test("with a council: the seats rest on a confirmed principle and settle the next question like it, until a decision that followed it is overturned", async () => {
    const { as, task, store } = setup();
    const seats = ["risk", "user", "operator"];
    const OPEN = (id: string, ...more: string[]): string[] => [
      "council",
      "open",
      id,
      "--topic",
      "privacy",
      "--stakes",
      "medium",
      "--confidence",
      "low",
      "--headline",
      "Who reads a person's page?",
      "--options",
      "Only their own charity's staff | Any charity's staff",
      "--reason",
      "It decides who can read what a person asked for.",
      ...more,
    ];
    const pass = async (id: string): Promise<void> => {
      for (const seat of seats)
        await a6g(
          ["council", "propose", id, "--seat", seat, "--none", ...(seat === "skeptic" ? ["--why", "Nothing smaller would do."] : [])],
          as("councillor")
        );
    };
    const opinion = (id: string, seat: string, ...rests: string[]) =>
      a6g(
        [
          "council",
          "opinion",
          id,
          "--seat",
          seat,
          "--a",
          "9 it's what they were told",
          "--b",
          "2 nobody agreed to that",
          "--confidence",
          "high",
          "--why",
          "They were told who reads it when they signed up.",
          "--from",
          "The sign-up words name their own charity's staff.",
          ...rests,
        ],
        as("councillor")
      );
    // The first question: the seats agree, and none says what its choice keeps, so it's the operator's. They confirm
    // the principle with their answer.
    await a6g(["task", "add", "A person's page"], as("planner"));
    assert.equal((await a6g(OPEN("1", "--principle", PAGE), as("planner"))).code, 0);
    await pass("1");
    for (const seat of seats) assert.equal((await opinion("1", seat)).code, 0);
    const first = await a6g(["council", "close", "1", "--recommend", "it's what they were told when they signed up"], as("planner"));
    assert.match(
      first.out,
      /^Raised to the operator: .*\nThe council agreed, and it's theirs all the same \(the risk, user and operator seats didn't find that \(a\) keeps/
    );
    assert.equal((await task()).ask?.principle, PAGE);
    assert.equal((await a6g(["task", "answer", "1", "--recommended", "--principle"], as(null))).code, 0);
    // The next question like it: the brief lists the principle, each seat rests its choice on it, and it's settled.
    await a6g(["task", "add", "A person's requests"], as("planner"));
    assert.equal((await a6g(OPEN("2"), as("planner"))).code, 0);
    await pass("2");
    assert.match(
      (await a6g(["council", "brief", "2", "--seat", "risk"], as("councillor"))).out,
      /Or rest it on a principle the operator confirmed, only where your first choice is plainly what it says \(--follows <id>\):\n {8}p1 \(privacy\): A person's page is read only by the staff of their own charity/
    );
    assert.match((await opinion("2", "risk", "--follows", "p7")).out, /p7 isn't a principle in force \(in force: p1\)/);
    for (const seat of seats) assert.equal((await opinion("2", seat, "--follows", "p1")).code, 0);
    const second = await a6g(
      ["council", "close", "2", "--recommend", "it's what p1 says", "--undo", "show requests to nobody but the person"],
      as("planner")
    );
    assert.equal(second.code, 0, second.out);
    assert.match(second.out, /^Settled by the council: \(a\) Only their own charity's staff\./);
    const [made] = await store().decisions.all();
    assert.match(
      made?.rule ?? "",
      /^privacy is the operator's wherever a choice moves what they guard \(Article 3\), and every seat found the choice moves none of it, or follows p1: every seat that sat/
    );
    assert.deepEqual([made?.route, made?.topic, (await task("2")).status], ["tell", "privacy", "proposed"]);
    // They overturn it: the principle was read wrong, and nothing rests on it again.
    assert.equal((await a6g(["decision", "review", "d1", "overturn", "--note", "Requests aren't the page: ask me"], as(null))).code, 0);
    assert.match((await a6g(["principle", "list"], as(null))).out, /^no principles in force \(a6g principle list --all shows those that ended\)/);
    assert.match((await a6g(["principle", "list", "--all"], as(null))).out, / · ended: the operator overturned d1, which followed it\n/);
    await a6g(["task", "add", "A person's messages"], as("planner"));
    // Their overturn also has the council advise on privacy until they set the agreement again.
    assert.match((await a6g(OPEN("3"), as("planner"))).out, /It advises \(the operator overturned d1, which a council had settled on privacy/);
    await pass("3");
    assert.match((await opinion("3", "risk", "--follows", "p1")).out, /p1 isn't a principle in force: the operator has confirmed none/);
  });
});
