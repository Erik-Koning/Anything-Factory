// The agreement's five levels (lib/tasks/agreement.ts), from asking first to deciding on its own: what each asks, what
// a council may settle under the last two (lib/tasks/council.ts), and what the approver may approve once a council has
// settled on building work that was the operator's (lib/tasks/model.ts settledToBuild).
import "./helpers.ts";
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  type Agreement,
  agreementFrom,
  agreementLines,
  DEFAULT_AGREEMENT,
  KINDS,
  leadDecides,
  LEVEL_MEANS,
  LEVEL_NAMES,
  LEVELS,
  levelAt,
  normalised,
  REACH,
  releases,
  RESERVED,
  route,
  stepOf,
  tableOf,
} from "../lib/tasks/agreement.ts";
import {
  arrive,
  askedBecause,
  cameOf,
  closeCouncil,
  type Council,
  councilText,
  giveOpinion,
  openCouncil,
  type OpinionInput,
  propose,
  reply,
  settledBecause,
  settlesUnder,
} from "../lib/tasks/council.ts";
import { moveRefusal, newTask, settledToBuild, type Task } from "../lib/tasks/model.ts";

const T0 = Date.parse("2026-12-01T12:00:00.000Z");
const min = (n: number): number => T0 + n * 60_000;
const at = (level: Agreement["level"], more: Partial<Agreement> = {}): Agreement => ({ ...DEFAULT_AGREEMENT, topics: {}, council: [], level, ...more });

const opened = (fields: Partial<Parameters<typeof openCouncil>[0]> = {}): Council =>
  openCouncil(
    {
      headline: "Who sees a customer's past orders?",
      reason: "Who sees an order decides what support can do.",
      options: ["Only the customer", "The customer and support"],
      topic: "product",
      stakes: "medium",
      confidence: "low",
      rule: "the agreement asks",
      agreement: null,
      settles: true,
      by: "planner",
      ...fields,
    },
    T0
  );
const scores = (given: string, confidence = "high"): OpinionInput => ({
  given: Object.fromEntries(given.split(",").map((score, i) => [String.fromCharCode(97 + i), `${score} the reason for this one`])),
  confidence,
  why: "From this seat, the first is what the direction asks for.",
  from: "The direction puts customers' trust first; orders are kept by customer.",
});
const NOTHING = "Nothing smaller or later would do.";
// Every seat arrived and passed its turn at the options, then gave these scores, in seat order.
const weighed = (c: Council, given: (string | (Partial<OpinionInput> & { marks: string }))[]): Council => {
  let next = c.seats.reduce((sat, s) => propose(arrive(sat, s.seat, min(1)), s.seat, null, min(1), s.seat === "skeptic" ? NOTHING : ""), c);
  given.forEach((entry, i) => {
    const { marks, ...rest } = typeof entry === "string" ? { marks: entry } : entry;
    next = giveOpinion(next, c.seats[i]?.seat ?? "", { ...scores(marks), ...rest }, min(2));
  });
  return next;
};
// Seats that differed answer each other once, holding: then the council is ready to close.
const held = (c: Council): Council => c.seats.reduce((next, s) => reply(next, s.seat, null, "Nothing new.", min(3)), c);
const LED = "under the operator's yours-only agreement the lead planner decides on the council's ranking";

describe("the agreement's five levels", () => {
  test("run from the most asked to the least, each asking about one kind of question fewer", () => {
    assert.deepEqual([...LEVELS], ["hands-on", "balanced", "hands-off", "yours-only", "on-its-own"]);
    assert.deepEqual(LEVELS.map(stepOf), [1, 2, 3, 4, 5]);
    assert.deepEqual(["1", 3, "5", "0", "6", "x", 2.5, null].map(levelAt), ["hands-on", "hands-off", "on-its-own", null, null, null, null, null]);
    for (const level of LEVELS) assert.ok(LEVEL_MEANS[level] && LEVEL_NAMES[level], level);
    const asked = LEVELS.map((level) => KINDS.filter((kind) => REACH[level][kind] === "asks"));
    assert.deepEqual(
      asked.map((kinds) => kinds.length),
      [5, 4, 3, 2, 0],
      "the last level asks about none of them"
    );
    // What a level asks about, the one before it asks about too.
    LEVELS.slice(1).forEach((level, i) => {
      const before = asked[i] ?? [];
      for (const kind of asked[i + 1] ?? []) assert.ok(before.includes(kind), `${level} asks about ${kind}, and the level before it doesn't`);
    });
    assert.deepEqual([LEVELS.filter(leadDecides), LEVELS.filter(releases)], [["yours-only", "on-its-own"], ["on-its-own"]]);
  });

  test("the two past hands-off grade a question as it does, and are set and read back like any level", () => {
    assert.deepEqual(tableOf("yours-only"), tableOf("hands-off"));
    assert.deepEqual(tableOf("on-its-own"), tableOf("hands-off"));
    const made = agreementFrom({ level: "on-its-own", topics: { cost: "ask" }, notes: "" });
    assert.ok(!("problem" in made) && made.level === "on-its-own" && made.topics.cost === "ask");
    assert.equal(normalised({ level: "yours-only" }).level, "yours-only");
    assert.equal(normalised({ level: "no-such-level" as never }).level, DEFAULT_AGREEMENT.level);
    assert.deepEqual(agreementFrom({ level: "none" }), { problem: "Choose a level: hands-on, balanced, hands-off, yours-only, on-its-own." });
  });

  test("what's always the operator's is asked at every level but the last, where the team decides it and flags it", () => {
    const call = { topic: "privacy", stakes: "high", confidence: "low" } as const;
    for (const level of LEVELS.slice(0, 4))
      assert.deepEqual(route(at(level), call, { technical: true, council: true }), {
        route: "ask",
        rule: "privacy is always the operator's (Article 3), whatever the agreement says",
      });
    // With a council it still goes there ("ask" is what sends it), and the council settles it; with none, the planner decides.
    assert.deepEqual(route(at("on-its-own"), call, { technical: true, council: true }), {
      route: "ask",
      rule: "privacy is the operator's (Article 3), and their agreement is on-its-own: the council decides it for them",
    });
    assert.deepEqual(route(at("on-its-own"), call), {
      route: "tell",
      rule: "privacy is the operator's (Article 3), and their agreement is on-its-own: decided for them, and flagged",
    });
    // A topic they set to always ask stays asked, whatever the level.
    assert.equal(route(at("on-its-own", { topics: { cost: "ask" } }), { topic: "cost", stakes: "low", confidence: "high" }).route, "ask");
    // And nothing is ever asked for its grade alone past balanced.
    for (const level of ["hands-off", "yours-only", "on-its-own"] as const)
      assert.equal(route(at(level), { topic: "product", stakes: "high", confidence: "low" }).route, "tell", level);
  });

  test("the planner's context says what the level in force leaves to the team", () => {
    const four = agreementLines(at("yours-only"), { technical: true, council: true }).join("\n");
    assert.match(four, /^Level yours-only: the team decides even where its council didn't agree, and asks only about what's always yours\./);
    assert.match(four, /The operator's: direction always; privacy and rules wherever a choice moves what they guard/);
    assert.match(
      four,
      /Where the council doesn't agree, the lead planner decides on its ranking and flags it: never what the operator guards \(that's settled by seats that agree, or by them\), nor where a seat says the question is theirs or fewer than half the seats weighed it\./
    );
    const five = agreementLines(at("on-its-own"), { technical: true, council: true }).join("\n");
    assert.match(
      five,
      /Nothing is asked for being the operator's by Article 3 \(privacy, rules, direction\): the council decides those too, each one flagged for their review\. A direction proposal is still theirs to answer\./
    );
    assert.match(
      five,
      /Where the council doesn't agree, the lead planner decides on its ranking and flags it: never to build work only the operator approves, which the seats agree on or the operator decides\./
    );
    assert.doesNotMatch(agreementLines(at("hands-off"), { technical: true, council: true }).join("\n"), /lead planner decides/);
    // With no council there's no ranking to decide on: nothing is said of one.
    assert.doesNotMatch(agreementLines(at("yours-only")).join("\n"), /lead planner decides/);
    assert.match(agreementLines(at("on-its-own")).join("\n"), /the team decides those too, each one flagged for their review/);
  });
});

describe("what a council may settle, by the level", () => {
  test("only the last level releases what Article 3 keeps the operator's, and an overturn or their own topic rule still holds", () => {
    for (const level of ["balanced", "hands-off", "yours-only"] as const) {
      assert.deepEqual(settlesUnder(at(level), "privacy"), {
        settles: true,
        guarded: "privacy is the operator's wherever a choice moves what they guard (Article 3)",
      });
      assert.equal(settlesUnder(at(level), "direction").settles, false, level);
    }
    for (const topic of RESERVED)
      assert.deepEqual(settlesUnder(at("on-its-own"), topic), {
        settles: true,
        released: `${topic} is the operator's (Article 3), and their agreement is on-its-own: the council decides it for them`,
      });
    assert.deepEqual(settlesUnder(at("on-its-own"), "product"), { settles: true });
    assert.match(settlesUnder(at("on-its-own"), "privacy", "d7").advises ?? "", /^the operator overturned d7, which a council had settled on privacy/);
    assert.match(settlesUnder(at("on-its-own", { topics: { cost: "ask" } }), "cost").advises ?? "", /^the agreement always asks about cost/);
  });

  test("where the seats didn't agree, the lead decides on their ranking only from yours-only up, and never a guarded question", () => {
    const split = held(weighed(opened(), ["8,3", "2,9", "7,4"]));
    const close = (c: Council, unclear: string | null) => closeCouncil(c, { recommendation: "customers expect it", by: "planner", unclear }, min(4));
    const asked = close(split, null);
    assert.deepEqual([asked.outcome?.verdict, asked.outcome?.result, asked.outcome?.led], ["contested", "asked", undefined]);
    const led = close(split, LED);
    assert.deepEqual([led.outcome?.verdict, led.outcome?.result, led.outcome?.recommended, led.outcome?.led], ["contested", "settled", "a", LED]);
    assert.equal(
      settledBecause(led),
      `the agreement asks; the council didn't agree, and ${LED}: 2 seats (user, skeptic) ranked (a) first; 1 seat (operator) ranked (b) first`
    );
    assert.match(cameOf(led.outcome as NonNullable<Council["outcome"]>), /^decided by the lead planner on the council's ranking: 2 seats/);
    assert.match(
      councilText(led, { id: "1", title: "t" }),
      /\nThe seats didn't agree, and it's settled all the same: under the operator's yours-only agreement/
    );
    // A seat that says the question is the operator's is heard: theirs, until the last level, where nothing comes back.
    const all = (c: Council, recommendation = "customers expect it") =>
      closeCouncil(c, { recommendation, by: "planner", unclear: LED, whatever: true }, min(40));
    const theirs = weighed(opened(), ["9,2", "9,2", { marks: "9,2", theirs: "they ruled on this last week" }]);
    assert.deepEqual(
      [close(theirs, null).outcome?.result, close(theirs, LED).outcome?.result, all(theirs).outcome?.result],
      ["asked", "asked", "settled"]
    );
    // A ranking is one at least half the seats made. One seat late: two of three ranked it, and the lead decides on that.
    const late = closeCouncil(weighed(opened(), ["9,2", "8,3"]), { recommendation: "customers expect it", by: "planner", unclear: LED }, min(40));
    assert.deepEqual([late.outcome?.verdict, late.outcome?.result, late.outcome?.recommended], ["no-quorum", "settled", "a"]);
    // One of three, or nobody: there's no ranking to decide on, so it's the operator's; at the last level the lead names the option.
    const one = closeCouncil(weighed(opened(), ["9,2"]), { recommendation: "customers expect it", by: "planner", unclear: LED }, min(40));
    assert.equal(one.outcome?.result, "asked");
    const empty = closeCouncil(opened(), { recommendation: "(b) the safer of the two", by: "planner", unclear: LED }, min(40));
    assert.deepEqual([empty.outcome?.verdict, empty.outcome?.result, empty.outcome?.recommended], ["no-quorum", "asked", "b"]);
    assert.deepEqual(
      [all(opened(), "(b) the safer of the two").outcome?.result, all(opened(), "(b) the safer of the two").outcome?.recommended],
      ["settled", "b"]
    );
    // What the operator guards is settled by seats that agree, or by them: a split on it is theirs at yours-only too.
    const guarded = held(
      weighed(opened({ topic: "privacy", guarded: "privacy is the operator's wherever a choice moves what they guard (Article 3)" }), [
        { marks: "8,3", keeps: "nothing more is shown about anyone" },
        { marks: "2,9", keeps: "nothing more is shown about anyone" },
        { marks: "7,4", keeps: "nothing more is shown about anyone" },
      ])
    );
    assert.deepEqual([close(guarded, LED).outcome?.result, close(guarded, LED).outcome?.led], ["asked", undefined]);
    // One the council only advises on stays the operator's whatever the level.
    const advised = held(
      weighed(opened({ settles: false, advises: "the agreement always asks about product: the council advises, and they decide" }), ["8,3", "2,9", "7,4"])
    );
    assert.equal(close(advised, LED).outcome?.result, "asked");
    assert.match(
      askedBecause(close(advised, LED)),
      /^the agreement always asks about product: the council advises, and they decide; the council didn't agree/
    );
  });

  test("a released question is settled like any other: no seat has to say what it keeps, and the option that builds is no exception", () => {
    const RELEASED = "privacy is the operator's (Article 3), and their agreement is on-its-own: the council decides it for them";
    const privacy = opened({ topic: "privacy", released: RELEASED });
    assert.deepEqual([privacy.released, privacy.guarded], [RELEASED, undefined]);
    const agreed = closeCouncil(weighed(privacy, ["9,2", "9,2", "9,2"]), { recommendation: "it's what they already do", by: "planner" }, min(3));
    assert.deepEqual([agreed.outcome?.result, agreed.outcome?.held], ["settled", undefined]);
    assert.equal(settledBecause(agreed), `${RELEASED}, and it settled it: every seat that sat (3 of 3) ranked (a) first, and none was unsure of it`);
    assert.match(councilText(agreed, { id: "1", title: "t" }), /\nReleased \(privacy is the operator's \(Article 3\), and their agreement is on-its-own/);
    // A guard never rides along with a release: the open keeps one or the other.
    assert.equal(opened({ topic: "privacy", guarded: "g", released: RELEASED }).released, undefined);
    // Split, and the lead decides it too, saying both things.
    const split = closeCouncil(
      held(weighed(privacy, ["8,3", "2,9", "7,4"])),
      {
        recommendation: "it's what they already do",
        by: "planner",
        unclear: "under the operator's on-its-own agreement the lead planner decides on the council's ranking",
      },
      min(4)
    );
    assert.match(
      settledBecause(split),
      /^privacy is the operator's \(Article 3\), and their agreement is on-its-own: the council decides it for them; the council didn't agree, and under/
    );
  });
});

describe("work only the operator approves, once a council has settled on building it", () => {
  const RULES = { mode: "thresholds", maxSize: "M", findings: "planner", stakeholders: "screened" } as const;
  const SCORE = { pain: 2, reach: 2, revenue: 2, wow: 1, distribution: 1, leverage: 1, urgency: 1, risk: 0, confidence: "hunch" };
  // A proposal over the team's size, as the approver finds it: with or without a council's settlement on it.
  const proposal = (council: Task["council"] = null, more: Partial<Task> = {}): Task =>
    ({
      ...newTask({ team: "fixture", title: "A loyalty scheme", kind: "feature", by: "planner", status: "proposed" }),
      id: "1",
      version: 1,
      score: { ...SCORE, size: "L" } as Task["score"],
      council,
      ...more,
    }) as Task;
  const RELEASED =
    "the approval rules: size L is over this team's M (team.json approval), and their agreement is on-its-own: the council decides it for them";
  // What the approver sent up, as a council at the last level sits on it: (a) builds it.
  const sentUp = (fields: Partial<Parameters<typeof openCouncil>[0]> = {}): Council =>
    opened({
      options: ["Build it as proposed", "Not now"],
      sent: "2026-12-01T11:00:00.000Z",
      builds: "a",
      drops: "b",
      released: RELEASED,
      releasedBuild: "a",
      ...fields,
    });
  const close = (c: Council, recommendation = "repeat buyers are the brief's first aim", at = 3): Council =>
    closeCouncil(
      c,
      {
        recommendation,
        by: "planner",
        unclear: "under the operator's on-its-own agreement the lead planner decides on the council's ranking",
        whatever: true,
      },
      min(at)
    );
  // As lib/tasks/decide.ts asks it, once the agreement and the decision log say the settlement still stands.
  const approve = (task: Task, stands = true): string | null =>
    moveRefusal(task, "approved", "approve", "approver", { all: [task], approval: RULES, settledBuild: (t) => stands && settledToBuild(t) });

  test("the approver approves it then, and only on seats that agreed", () => {
    assert.match(approve(proposal()) ?? "", /size L, over this team's M, is the operator's to approve/);
    const built = close(weighed(sentUp(), ["9,2", "9,2", "9,2"]));
    assert.deepEqual([built.outcome?.result, built.outcome?.verdict, built.outcome?.recommended, built.releasedBuild], ["settled", "clear", "a", "a"]);
    assert.equal(settledToBuild(proposal(built)), true);
    assert.equal(approve(proposal(built)), null);
    // A mover that doesn't ask whether it still stands lets nothing through.
    assert.match(moveRefusal(proposal(built), "approved", "approve", "approver", { all: [], approval: RULES }) ?? "", /is the operator's to approve/);
    assert.match(approve(proposal(built), false) ?? "", /is the operator's to approve/);
    // It settled on not building it.
    const not = close(weighed(sentUp(), ["2,9", "2,9", "2,9"]), "checkout comes first");
    assert.deepEqual([not.outcome?.result, settledToBuild(proposal(not))], ["settled", false]);
    // A council that sat on something else, is still sitting, or wasn't told which option builds the work.
    assert.equal(settledToBuild(proposal(close(weighed(sentUp({ sent: undefined }), ["9,2", "9,2", "9,2"])))), false);
    assert.equal(settledToBuild(proposal(sentUp())), false);
    assert.equal(settledToBuild(proposal(close(weighed(sentUp({ releasedBuild: undefined }), ["9,2", "9,2", "9,2"])))), false);
    // Below the last level the option that builds is guarded, never released: nothing to approve on.
    const guarded = closeCouncil(
      weighed(opened({ options: ["Build it as proposed", "Not now"], sent: "2026-12-01T11:00:00.000Z", builds: "a", guarded: "g", theirBuild: "a" }), [
        { marks: "9,2", keeps: "nothing they guard moves" },
        { marks: "9,2", keeps: "nothing they guard moves" },
        { marks: "9,2", keeps: "nothing they guard moves" },
      ]),
      { recommendation: "repeat buyers are the brief's first aim", by: "planner" },
      min(3)
    );
    assert.deepEqual([guarded.outcome?.result, settledToBuild(proposal(guarded))], ["asked", false]);
  });

  test("the lead never decides to build it: a split, a tie or an empty council on the building option is the operator's, at the last level too", () => {
    // Two to one for building it: the seats didn't agree, and building is the one thing the lead doesn't decide.
    const split = close(held(weighed(sentUp(), ["9,2", "9,2", "2,9"])), "repeat buyers are the brief's first aim", 4);
    assert.deepEqual([split.outcome?.verdict, split.outcome?.result, split.outcome?.led], ["contested", "asked", undefined]);
    assert.equal(
      split.outcome?.held,
      "the seats didn't agree on (a), which builds work only the operator approves, and that isn't the lead planner's to decide"
    );
    assert.equal(
      askedBecause(split),
      `${RELEASED}; the council didn't agree (2 seats (user, operator) ranked (a) first; 1 seat (skeptic) ranked (b) first), and the seats didn't agree on (a), which builds work only the operator approves, and that isn't the lead planner's to decide`
    );
    assert.match(councilText(split, { id: "1", title: "t" }), /\nStill the operator's: the seats didn't agree on \(a\)/);
    assert.equal(settledToBuild(proposal(split)), false);
    // Two to one against: not building it is the lead's to decide, like any question at this level.
    const against = close(held(weighed(sentUp(), ["2,9", "2,9", "9,2"])), "checkout comes first", 4);
    assert.deepEqual([against.outcome?.result, against.outcome?.recommended, Boolean(against.outcome?.led)], ["settled", "b", true]);
    // Nobody came: the planner naming (a) is the planner approving its own proposal.
    const empty = close(sentUp(), "(a) repeat buyers are the brief's first aim", 40);
    assert.deepEqual([empty.outcome?.verdict, empty.outcome?.result, settledToBuild(proposal(empty))], ["no-quorum", "asked", false]);
    assert.deepEqual(
      [close(sentUp(), "(b) checkout comes first", 40).outcome?.result, close(sentUp(), "(b) checkout comes first", 40).outcome?.recommended],
      ["settled", "b"]
    );
  });

  test("a tie has no first: at the last level the lead names which of the tied options it decides on, and below it the operator does", () => {
    // Two seats of the same weight (a design question's first two), one first choice each, the same scores.
    const tied = (c: Council): Council => weighed(c, ["9,2", "2,9"]);
    const plain = tied(opened({ topic: "design" }));
    assert.throws(
      () => close(plain, "customers expect it", 40),
      /the council's ranking is a tie between \(a\) and \(b\), and under the operator's agreement it's yours to decide: start the recommendation with the one you decide on/
    );
    const named = close(plain, "(b) support needs it", 40);
    assert.deepEqual([named.outcome?.result, named.outcome?.recommended, Boolean(named.outcome?.led)], ["settled", "b", true]);
    // At yours-only a tie isn't a ranking: the operator's.
    const below = closeCouncil(plain, { recommendation: "customers expect it", by: "planner", unclear: LED }, min(40));
    assert.deepEqual([below.outcome?.result, below.outcome?.recommended], ["asked", "a"]);
    // On work only they approve, the tied option that builds it can't be the one named.
    const build = close(tied(sentUp({ topic: "design" })), "(a) repeat buyers are the brief's first aim", 40);
    assert.deepEqual([build.outcome?.result, settledToBuild(proposal(build))], ["asked", false]);
    assert.equal(close(tied(sentUp({ topic: "design" })), "(b) checkout comes first", 40).outcome?.result, "settled");
  });

  test("it's a yes to the task the council read: screened, scored or edited since, it's the operator's again", () => {
    const built = close(weighed(sentUp(), ["9,2", "9,2", "9,2"]));
    const at = (minutes: number): string => new Date(min(minutes)).toISOString();
    const since = (what: string, minutes: number): Task => proposal(built, { history: [{ at: at(minutes), by: "planner", what }] });
    assert.equal(settledToBuild(since("scored: priority 40 (size XL, hunch)", 5)), false, "a new size");
    assert.equal(settledToBuild(since("edited body", 5)), false, "other words");
    assert.equal(settledToBuild(since("scored: priority 30 (size L, hunch)", 1)), true, "scored before the council closed");
    assert.equal(settledToBuild(since("researching → proposed: d1: the council settled on building it", 5)), true, "a move isn't a change");
    assert.match(approve(since("scored: priority 40 (size XL, hunch)", 5)) ?? "", /is the operator's to approve/);
    // A stakeholder's words screened risky are approved the same way, unless they were screened again since.
    const risky = (when: string): Partial<Task> => ({
      by: "stakeholder",
      score: { ...SCORE, size: "S" } as Task["score"],
      screen: { verdict: "risky", by: "planner", at: when, note: "it changes who can sign in" },
    });
    assert.match(approve(proposal(null, risky(at(-60)))) ?? "", /was screened risky \(it changes who can sign in\): the operator decides it/);
    assert.equal(approve(proposal(built, risky(at(-60)))), null);
    assert.equal(settledToBuild(proposal(built, risky(at(30)))), false);
    assert.match(approve(proposal(built, risky(at(30)))) ?? "", /was screened risky/);
  });
});
