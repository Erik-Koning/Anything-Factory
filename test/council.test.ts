// The council (lib/tasks/council.ts, lib/commands/council.ts): who sits, the phases and their limits, the ranking, what
// a close makes of it, and what the planner and a councillor read of it in their rules and each wake.
import { a6g, baseTeam, makeRepo, ROOT, tmp } from "./helpers.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { loadTeam, type RawTeam } from "../lib/config.ts";
import { levelDiagram, NO_JOURNEY } from "../lib/tasks/graph.ts";
import { compile } from "../lib/prompts.ts";
import { type Agreement, DEFAULT_AGREEMENT, TOPICS } from "../lib/tasks/agreement.ts";
import { agreementControl } from "../lib/tasks/controls.ts";
import {
  amendmentOf,
  arrive,
  askedBecause,
  briefFor,
  cameOf,
  closeCouncil,
  confirm,
  COUNCIL_LIMITS,
  type Council,
  councilLine,
  councilText,
  giveOpinion,
  nextFor,
  openCouncil,
  type OpinionInput,
  phaseOf,
  propose,
  quorumOf,
  reply,
  SEAT_FIRST,
  SEATS,
  seatsFor,
  settledOn,
  settlesUnder,
  standDown,
  tally,
} from "../lib/tasks/council.ts";
import { fileStore } from "../lib/tasks/files.ts";
import { newTask, OPERATOR, type Task } from "../lib/tasks/model.ts";
import { checkIns, councilOverturned } from "../lib/tasks/decisions.ts";
import { agreementContext, summary, unweighed } from "../lib/tasks/ops.ts";
import { update } from "../lib/tasks/store.ts";

const T0 = Date.parse("2026-11-28T12:00:00.000Z");
const min = (n: number): number => T0 + n * 60_000;

const opened = (fields: Partial<Parameters<typeof openCouncil>[0]> = {}): Council =>
  openCouncil(
    {
      headline: "Who sees a customer's past orders?",
      reason: "Who sees an order is the operator's: it decides what support can do.",
      options: ["Only the customer", "The customer and support"],
      topic: "product",
      stakes: "medium",
      confidence: "low",
      rule: "hands-on: medium stakes with low confidence is asked",
      agreement: null,
      settles: true,
      by: "planner",
      ...fields,
    },
    T0
  );
// A seat's scores: "7,3" for (a) and (b), each with a reason.
const scores = (given: string, confidence = "high", why = "From this seat, the first is what the direction asks for."): OpinionInput => ({
  given: Object.fromEntries(given.split(",").map((score, i) => [String.fromCharCode(97 + i), `${score} the reason for this one`])),
  confidence,
  why,
  from: "The direction puts customers' trust first; orders are kept by customer.",
});
// The skeptic's turn at the options says why it adds none.
const NOTHING = "Nothing smaller or later would do.";
const noneWhy = (seat: string): string => (seat === "skeptic" ? NOTHING : "");
// Each option's score as a council's opinions stand, by key.
const tallyOfScores = (c: Council): Record<string, number> => Object.fromEntries(tally(c).options.map((o) => [o.key, o.score]));
// An agreement whose operator keeps changes of scope theirs: always asked, and not left to the council.
const SCOPE_THEIRS: Agreement = { ...DEFAULT_AGREEMENT, council: [] };
// A council with every seat arrived, nothing added, and these opinions, in seat order.
const weighed = (c: Council, given: [string, string?][], at = 2): Council => {
  let next = c.seats.reduce((sat, s) => propose(arrive(sat, s.seat, min(1)), s.seat, null, min(1), noneWhy(s.seat)), c);
  given.forEach(([marks, confidence], i) => {
    const seat = c.seats[i]?.seat ?? "";
    next = giveOpinion(next, seat, scores(marks, confidence), min(at));
  });
  return next;
};

describe("who sits on a council", () => {
  test("every topic has five different seats, a skeptic among them, and the first three are a council of their own", () => {
    for (const topic of TOPICS) {
      const full = seatsFor(topic, "high");
      assert.equal(full.length, 5, topic);
      assert.equal(new Set(full.map((s) => s.seat)).size, 5, `${topic}: no seat twice`);
      assert.ok(
        full.some((s) => s.seat === "skeptic"),
        `${topic}: a skeptic sits`
      );
      assert.ok(full.every((s) => (SEATS as readonly string[]).includes(s.seat) && s.weight >= 1 && s.weight <= 3));
      assert.deepEqual(seatsFor(topic, "medium"), full.slice(0, 3), `${topic}: the small council is the first three`);
      assert.deepEqual(seatsFor(topic, "low"), full.slice(0, 3));
    }
    assert.deepEqual(seatsFor("security", "high").slice(0, 2), [
      { seat: "risk", weight: 3 },
      { seat: "engineering", weight: 3 },
    ]);
  });

  test("a clear result settles only what the agreement could leave to the team", () => {
    assert.deepEqual(settlesUnder(DEFAULT_AGREEMENT, "product"), { settles: true });
    // A change of scope is always asked, and left to the council by default: a clear result settles it. An operator
    // who keeps it theirs is asked whatever the council finds.
    assert.deepEqual(settlesUnder(DEFAULT_AGREEMENT, "scope"), { settles: true });
    assert.match(settlesUnder(SCOPE_THEIRS, "scope").advises ?? "", /the agreement always asks about scope: the council advises/);
    assert.equal(settlesUnder({ ...DEFAULT_AGREEMENT, topics: {} }, "scope").settles, true);
    // Privacy and the team's rules are guarded: a clear result settles one only where the seats found the choice moves
    // nothing the operator guards (closeCouncil). Under a hands-on agreement the council advises, as it always does
    // on the direction.
    for (const topic of ["privacy", "rules"] as const) {
      assert.deepEqual(settlesUnder({ ...DEFAULT_AGREEMENT, level: "hands-off" }, topic), {
        settles: true,
        guarded: `${topic} is the operator's wherever a choice moves what they guard (Article 3)`,
      });
      assert.equal(settlesUnder(DEFAULT_AGREEMENT, topic).settles, true);
      assert.match(
        settlesUnder({ ...DEFAULT_AGREEMENT, level: "hands-on" }, topic).advises ?? "",
        /is the operator's \(Article 3\), and their agreement is hands-on: the council advises/
      );
    }
    assert.match(
      settlesUnder({ ...DEFAULT_AGREEMENT, level: "hands-off" }, "direction").advises ?? "",
      /direction is always the operator's \(Article 3\)/
    );
  });
});

describe("a guarded question", () => {
  // A privacy question at medium stakes: risk, user and operator sit. Each ranks (a) first.
  const GUARDED = "privacy is the operator's wherever a choice moves what they guard (Article 3)";
  const guarded = (fields: Partial<Parameters<typeof openCouncil>[0]> = {}): Council => opened({ topic: "privacy", guarded: GUARDED, ...fields });
  const KEEPS = "nothing more is shown about anyone, and nobody gains access";
  // Every seat arrived and passed its turn, then each gives (a) 9 and (b) 2 with what its choice rests on.
  const voted = (c: Council, rests: Partial<OpinionInput>[], known: string[] | null = null): Council => {
    let next = c.seats.reduce((sat, s) => propose(arrive(sat, s.seat, min(1)), s.seat, null, min(1), noneWhy(s.seat)), c);
    rests.forEach((rest, i) => {
      next = giveOpinion(next, c.seats[i]?.seat ?? "", { ...scores("9,2"), ...rest }, min(2), known);
    });
    return next;
  };
  const close = (c: Council, inForce: string[] = []): Council =>
    closeCouncil(c, { recommendation: "it's what they already do", by: "planner", inForce }, min(3));

  test("is settled only when every seat that sat says its first choice moves nothing the operator guards", () => {
    assert.deepEqual(
      guarded().seats.map((s) => s.seat),
      ["risk", "user", "operator"]
    );
    const all = close(voted(guarded(), [{ keeps: KEEPS }, { keeps: KEEPS }, { keeps: KEEPS }]));
    assert.deepEqual([all.outcome?.verdict, all.outcome?.result, all.outcome?.held], ["clear", "settled", undefined]);
    // Agreeing isn't enough: one seat that didn't say so, and it's the operator's, with why.
    const two = close(voted(guarded(), [{ keeps: KEEPS }, { keeps: KEEPS }, {}]));
    assert.deepEqual([two.outcome?.verdict, two.outcome?.result], ["clear", "asked"]);
    assert.equal(two.outcome?.held, "the operator seat didn't find that (a) keeps what the operator guards as it is, or follows a principle of theirs");
    assert.equal(
      askedBecause(two),
      `${GUARDED}; the council agreed (every seat that sat (3 of 3) ranked (a) first, and none was unsure of it), but the operator seat didn't find that (a) keeps what the operator guards as it is, or follows a principle of theirs`
    );
    assert.match(councilText(two, { id: "1", title: "t" }), /\nAgreed, and still the operator's: the operator seat didn't find/);
    // The same votes on a question that isn't guarded settle it, as they always did.
    assert.equal(close(voted(opened(), [{}, {}, {}])).outcome?.result, "settled");
    // A seat that says it's the operator's still stops it, whatever it rests on.
    const theirs = close(voted(guarded(), [{ keeps: KEEPS }, { keeps: KEEPS }, { keeps: KEEPS, theirs: "they ruled on this last week" }]));
    assert.deepEqual([theirs.outcome?.result, theirs.outcome?.held], ["asked", undefined]);
  });

  test("a seat may rest its choice on a principle the operator confirmed, while it's in force", () => {
    const c = voted(guarded(), [{ follows: "p12" }, { keeps: KEEPS }, { follows: "P12" }], ["p12"]);
    assert.deepEqual(
      c.opinions.map((o) => [o.keeps ?? null, o.follows ?? null]),
      [
        [null, "p12"],
        [KEEPS, null],
        [null, "p12"],
      ]
    );
    assert.equal(close(c, ["p12"]).outcome?.result, "settled");
    // Withdrawn, or ended by an overturn, before the close: it no longer carries the seats that rested on it.
    const ended = close(c, []);
    assert.equal(ended.outcome?.result, "asked");
    assert.match(ended.outcome?.held ?? "", /^the risk and operator seats didn't find that \(a\) keeps what the operator guards/);
    // One that isn't in force is refused as it's given, and so is anything that isn't a principle's id.
    assert.throws(() => voted(guarded(), [{ follows: "p9" }], ["p12"]), /p9 isn't a principle in force \(in force: p12\)/);
    assert.throws(() => voted(guarded(), [{ follows: "p9" }], []), /p9 isn't a principle in force: the operator has confirmed none/);
    assert.throws(() => voted(guarded(), [{ follows: "the direction" }]), /--follows names a principle the operator confirmed, by its id/);
    assert.throws(() => voted(guarded(), [{ keeps: "x".repeat(161) }]), /keep --keeps to 160 characters/);
    assert.match(councilText(c, { id: "1", title: "t" }), /\n {4}its first choice follows the operator's principle p12/);
  });

  test("never settles on the option that builds work only the operator approves, nor on one changed in the last round", () => {
    // What the approver sent up because only the operator approves it: (a) builds it.
    const sentUp = guarded({ topic: "product", guarded: "work screened risky is the operator's to approve", theirBuild: "a" });
    const built = close(voted(sentUp, [{ keeps: KEEPS }, { keeps: KEEPS }, { keeps: KEEPS }]));
    assert.deepEqual([built.outcome?.result, built.outcome?.held], ["asked", "(a) builds work only the operator approves"]);
    // An option a seat added carries no word of the approver's on whether it builds the work: it's the operator's.
    let added = propose(arrive(sentUp, "user", min(1)), "user", { option: "Only for customers who ask", why: "a smaller version of the same" }, min(1));
    for (const seat of ["operator", "skeptic"]) added = propose(arrive(added, seat, min(1)), seat, null, min(1), noneWhy(seat));
    for (const s of sentUp.seats) added = giveOpinion(added, s.seat, { ...scores("2,3,9"), keeps: KEEPS }, min(2));
    const variant = close(added);
    assert.deepEqual(
      [variant.outcome?.verdict, variant.outcome?.result, variant.outcome?.held],
      [
        "clear",
        "asked",
        "(c) was added by the user seat, and on work only the operator approves the council settles only a choice the approver put that doesn't build it",
      ]
    );
    // What a choice keeps is a finding in words: a tick, a shrug or a "not applicable" isn't one.
    for (const said of ["n/a", "no", "unsure", "nothing changes"])
      assert.throws(() => voted(guarded(), [{ keeps: said }]), /--keeps says what stays as it is, in a line you checked/, said);
    // Not building it is the team's to settle, where every seat finds that choice moves nothing.
    let against = sentUp.seats.reduce((sat, s) => propose(arrive(sat, s.seat, min(1)), s.seat, null, min(1), noneWhy(s.seat)), sentUp);
    for (const s of sentUp.seats) against = giveOpinion(against, s.seat, { ...scores("2,9"), keeps: "nothing is built, so nothing changes" }, min(2));
    assert.equal(close(against).outcome?.result, "settled");
    // What a seat's choice rests on was said of its scores as they were: new scores, and it's said again or gone.
    const split = voted(guarded(), [{ keeps: KEEPS }, { keeps: KEEPS }]);
    const third = giveOpinion(split, "operator", { ...scores("3,8"), keeps: "(b) changes nothing either" }, min(2));
    const revised = reply(third, "operator", scores("9,2"), "The risk seat is right about who could read it.", min(4));
    assert.equal(revised.opinions.find((o) => o.seat === "operator")?.keeps, undefined);
    assert.equal(revised.opinions.find((o) => o.seat === "risk")?.keeps, KEEPS, "the others' stand");
    const again = reply(third, "operator", { ...scores("9,2"), keeps: KEEPS }, "The risk seat is right about who could read it.", min(4));
    assert.equal(again.opinions.find((o) => o.seat === "operator")?.keeps, KEEPS);
    // Holding keeps what it said.
    const held = reply(third, "operator", null, "Nothing new.", min(4));
    assert.equal(held.opinions.find((o) => o.seat === "operator")?.keeps, "(b) changes nothing either");
    // Agreement reached only in the last round is on the option as changed, which no seat weighed against what's
    // guarded: it's the operator's.
    let gap = guarded().seats.reduce((sat, s) => propose(arrive(sat, s.seat, min(1)), s.seat, null, min(1), noneWhy(s.seat)), guarded());
    for (const [seat, marks] of [
      ["risk", "9,6"],
      ["user", "4,9"],
      ["operator", "3,8"],
    ] as const)
      gap = giveOpinion(gap, seat, { ...scores(marks), keeps: KEEPS }, min(2));
    gap = reply(gap, "risk", null, "Still the first, from here.", min(4), { wants: { key: "b", change: "staff read it only while a request is open" } });
    gap = reply(reply(gap, "user", null, "They need it daily.", min(4)), "operator", null, "Nothing new.", min(5));
    for (const seat of ["risk", "user", "operator"]) gap = confirm(gap, seat, { accepts: true, confidence: "high", text: "With that, yes." }, min(6));
    const amended = closeCouncil(gap, { recommendation: "staff can still help, and only when asked", by: "planner" }, min(7));
    assert.deepEqual([amended.outcome?.verdict, amended.outcome?.result], ["clear", "asked"]);
    assert.match(
      amended.outcome?.held ?? "",
      /^the seats took \(b\) only as changed in the last round, and none weighed the change against what the operator guards$/
    );
  });

  test("a seat's brief says what guarded means, and lists the operator's principles", () => {
    const c = guarded();
    const sat = c.seats.reduce((next, s) => propose(arrive(next, s.seat, min(1)), s.seat, null, min(1), noneWhy(s.seat)), c);
    const brief = briefFor(sat, "risk", { id: "1", title: "t", body: "" }, min(2), [
      { id: "p12", text: "A count comes before a build on anything the pilot hasn't shown", topic: "product" },
    ]);
    assert.match(brief, /each finds its choice moves nothing the operator guards, the council settles it/);
    assert.match(brief, /\[--keeps "<what stays as it is, in a line>"\] \[--follows <id>\]/);
    assert.match(
      brief,
      /This question is guarded: privacy is the operator's wherever a choice moves what they guard \(Article 3\)\. Agreeing isn't enough to settle it\./
    );
    assert.match(brief, /no more about a person is collected, shown, moved or kept; nobody gains access; no check is loosened/);
    assert.match(brief, /\n {8}p12 \(product\): A count comes before a build on anything the pilot hasn't shown/);
    // A question that isn't guarded says nothing of it, and offers a principle only where there is one.
    const plain = opened();
    const plainSat = plain.seats.reduce((next, s) => propose(arrive(next, s.seat, min(1)), s.seat, null, min(1), noneWhy(s.seat)), plain);
    assert.doesNotMatch(briefFor(plainSat, "user", { id: "1", title: "t", body: "" }, min(2)), /--keeps|--follows|guarded/);
    assert.match(
      briefFor(plainSat, "user", { id: "1", title: "t", body: "" }, min(2), [{ id: "p3", text: "Trust first" }]),
      /\[--follows <id>\] {3}only where your first choice is plainly what a principle the operator confirmed says:\n {8}p3: Trust first/
    );
  });
});

describe("opening a council", () => {
  test("it takes a headline, a reason and two to four options, and seats by the topic and the stakes", () => {
    const c = opened();
    assert.deepEqual([c.id, c.n, c.settles], ["c1", 1, true]);
    assert.deepEqual(
      c.seats.map((s) => s.seat),
      ["user", "operator", "skeptic"]
    );
    assert.deepEqual(
      c.options.map((o) => [o.key, o.text, o.by]),
      [
        ["a", "Only the customer", "planner"],
        ["b", "The customer and support", "planner"],
      ]
    );
    assert.equal(opened({ stakes: "high" }).seats.length, 5);
    assert.throws(() => opened({ options: ["Only one"] }), /a council weighs options: give the 2 to 3 you see/);
    // Two or three from the planner, so two seats always have room for one of their own.
    assert.throws(() => opened({ options: ["a", "b", "c", "d"].map((o) => `Option ${o}`) }), /give at most 3 options/);
    assert.throws(() => opened({ options: ["Ship it", "ship it!"] }), /is given twice/);
    assert.throws(() => opened({ options: ["Yes", "x".repeat(81)] }), /at most 80 characters/);
    assert.throws(() => opened({ headline: "" }), /lead with the decision/);
    assert.throws(() => opened({ headline: "Scope #12 to src/app.ts?" }), /the headline has a task number in it/);
    assert.throws(() => opened({ reason: " " }), /say why it's the operator's/);
  });

  test("a task gets two councils at most, and never a second while the first sits", () => {
    const first = opened();
    assert.throws(() => opened({ before: first }), /council c1 is still sitting on it/);
    const closed = {
      ...first,
      outcome: { verdict: "no-quorum", result: "asked", why: "", recommended: "a", recommendation: "", scores: {}, by: "planner", at: "" },
    } as Council;
    const second = opened({ before: closed });
    assert.deepEqual([second.id, second.n], ["c2", 2]);
    assert.throws(() => opened({ before: { ...second, outcome: closed.outcome } as Council }), /has had 2 councils, the most one gets/);
  });
});

describe("the phases", () => {
  test("it waits for its first member, then each phase ends when every seat has had its turn or its minutes are up", () => {
    const c = opened();
    assert.deepEqual(phaseOf(c, min(5)), { phase: "proposing", until: min(COUNCIL_LIMITS.conveneMin) });
    assert.equal(phaseOf(c, min(COUNCIL_LIMITS.conveneMin)).phase, "ready", "nobody arrived: the planner closes it without a council");
    // The first member arrives; the clock runs from then.
    const sat = arrive(c, "user", min(2));
    assert.equal(arrive(sat, "operator", min(4)).satAt, sat.satAt, "a later arrival doesn't move it");
    assert.deepEqual(phaseOf(sat, min(3)), { phase: "proposing", until: min(2 + COUNCIL_LIMITS.proposeMin) });
    // Two of three have their turn, the third never does: the options settle when the window closes.
    const two = propose(propose(sat, "user", null, min(3)), "operator", null, min(4));
    assert.equal(phaseOf(two, min(13)).phase, "proposing");
    assert.deepEqual(phaseOf(two, min(14)), { phase: "weighing", until: min(14 + COUNCIL_LIMITS.weighMin) });
    // All three: it moves on at once, timed from the last of them.
    const all = propose(two, "skeptic", null, min(5), NOTHING);
    assert.deepEqual(phaseOf(all, min(5)), { phase: "weighing", until: min(5 + COUNCIL_LIMITS.weighMin) });
  });

  test("the seats debate only when they didn't agree, once, and a late seat is left out", () => {
    const agreed = weighed(opened(), [["8,3"], ["9,2"], ["7,4"]]);
    assert.equal(phaseOf(agreed, min(2)).phase, "ready", "every seat ranked (a) first: nothing to debate");
    const split = weighed(opened(), [["8,3"], ["2,9"], ["7,4"]]);
    assert.deepEqual(phaseOf(split, min(3)), { phase: "debating", until: min(2 + COUNCIL_LIMITS.debateMin) });
    const answered = reply(
      reply(split, "user", null, "Support's daily use doesn't outweigh privacy.", min(4)),
      "operator",
      null,
      "The direction says support first.",
      min(4)
    );
    assert.equal(phaseOf(answered, min(5)).phase, "debating", "the skeptic has yet to answer");
    assert.equal(phaseOf(answered, min(2 + COUNCIL_LIMITS.debateMin)).phase, "ready", "and is left out once the window closes");
    assert.equal(phaseOf(reply(answered, "skeptic", null, "Neither changes my view.", min(5)), min(5)).phase, "ready");
    // A seat that never gave an opinion: the weighing closes without it.
    const two = weighed(opened(), [["8,3"], ["2,9"]]);
    assert.equal(phaseOf(two, min(5)).phase, "weighing");
    assert.equal(phaseOf(two, min(1 + COUNCIL_LIMITS.weighMin)).phase, "debating");
    // Changing a score in the debate doesn't end the debate for the others: it's judged on what was first given.
    const changed = reply(split, "operator", scores("8,3", "medium"), "The user seat is right about what customers expect.", min(4));
    assert.equal(tally(changed).unanimous, true);
    assert.equal(phaseOf(changed, min(5)).phase, "debating");
  });
});

describe("a seat's turn", () => {
  test("one option each at most, five in all, and none that's there already", () => {
    const sat = arrive(opened({ options: ["One", "Two", "Three"] }), "user", min(1));
    assert.throws(() => propose(sat, "risk", null, min(2)), /the risk seat isn't on this council: user, operator, skeptic sit/);
    assert.throws(() => propose(sat, "chair", null, min(2)), /say which seat is yours: --seat user\|operator\|skeptic/);
    assert.throws(() => propose(sat, "user", { option: "two!", why: "x" }, min(2)), /\(b\) "Two" is that option already/);
    assert.throws(() => propose(sat, "user", { option: "Five", why: "" }, min(2)), /say what the options so far leave out/);
    const added = propose(sat, "user", { option: "Neither, yet", why: "Nobody has asked for either." }, min(2));
    assert.deepEqual(added.options.at(-1) && [added.options.at(-1)?.key, added.options.at(-1)?.by, added.options.at(-1)?.why], [
      "d",
      "user",
      "Nobody has asked for either.",
    ]);
    assert.throws(() => propose(added, "user", null, min(3)), /the user seat has had its turn/);
    const five = propose(added, "operator", { option: "Both, in turn", why: "x" }, min(3));
    assert.throws(() => propose(five, "skeptic", { option: "A sixth", why: "x" }, min(3)), /already weighs 5 options, the most a question offers/);
    // The skeptic's turn is where a missing option is looked for: with none to add, it says why, and that's kept.
    assert.throws(
      () => propose(five, "skeptic", null, min(3)),
      /the skeptic's turn at the options is where a missing one is found: add it .*, or say in a line why there is none: --none --why/
    );
    assert.throws(() => propose(five, "skeptic", null, min(3), "x".repeat(161)), /keep --why to 160 characters/);
    assert.equal(propose(five, "skeptic", null, min(3), NOTHING).proposals.at(-1)?.why, NOTHING);
    assert.equal(propose(five, "skeptic", null, min(3), NOTHING).proposals.at(-1)?.key, null);
    assert.throws(() => propose(added, "operator", null, min(20)), /an option is added while the council is proposing; now the options are settled/);
  });

  test("an opinion scores every option, with one first choice, how sure it is and why", () => {
    const c = weighed(opened(), []);
    const give = (input: Partial<OpinionInput>) => giveOpinion(c, "user", { ...scores("8,3"), ...input }, min(2));
    assert.throws(
      () => give({ given: { a: "8 fine" } }),
      /score every option with a whole number, 0 \(it would be a mistake\) to 10 \(plainly right\).*\(\(b\) has none\)/
    );
    assert.throws(() => give({ given: { a: "eight", b: "3 no" } }), /"eight" for \(a\) starts with no such score/);
    assert.throws(() => give({ given: { a: "11 yes", b: "3 no" } }), /score every option/);
    assert.throws(() => give({ given: { a: "8", b: "3 no" } }), /say why \(a\) gets 8/);
    assert.throws(() => give({ given: { a: "7 yes", b: "7 also" } }), /give one option your highest score: \(a\) and \(b\) both have 7/);
    assert.throws(() => give({ given: { a: "7 yes", b: "3 no", c: "9 other" } }), /there's no option \(c\)/);
    assert.throws(() => give({ confidence: "certain" }), /say how sure you are of your first choice/);
    assert.throws(() => give({ why: "" }), /give your reasoning as a whole/);
    assert.throws(() => give({ why: "x".repeat(601) }), /keep --why to 600 characters/);
    assert.throws(() => give({ given: { a: `8 ${"x".repeat(161)}`, b: "3 no" } }), /keep the reason for \(a\) to 160 characters/);
    const given = give({ given: { a: "8/10: customers expect it", b: "3 support would see everything" } });
    assert.deepEqual(given.opinions[0]?.scores, { a: 8, b: 3 });
    assert.deepEqual(given.opinions[0]?.notes, { a: "customers expect it", b: "support would see everything" });
    assert.throws(() => giveOpinion(given, "user", scores("2,9"), min(3)), /the user seat has given its opinion/);
    assert.throws(
      () => giveOpinion(arrive(opened(), "user", min(1)), "user", scores("8,3"), min(2)),
      /scores are given once the options are settled; now options are still being added/
    );
  });

  test("in the debate a seat answers once: it holds, or changes its scores and keeps what it scored before", () => {
    const split = weighed(opened(), [["8,3"], ["2,9"], ["7,4"]]);
    assert.throws(
      () => reply(weighed(opened(), [["8,3"], ["9,2"], ["7,4"]]), "user", null, "x", min(3)),
      /a seat changes its scores, or holds, while the council is debating/
    );
    assert.throws(() => reply(split, "user", null, " ", min(3)), /say why you hold, having read the others/);
    assert.throws(() => reply(split, "user", scores("8,3"), "", min(3)), /say what changed your mind/);
    const held = reply(split, "user", null, "Nothing new for this seat.", min(3));
    assert.deepEqual([held.opinions[0]?.reply?.held, held.opinions[0]?.scores], [true, { a: 8, b: 3 }]);
    assert.throws(() => reply(held, "user", null, "again", min(4)), /has answered the others already: one reply each/);
    const changed = reply(split, "operator", scores("8,3", "medium"), "The user seat showed what customers expect.", min(3));
    const mine = changed.opinions.find((o) => o.seat === "operator");
    assert.deepEqual([mine?.scores, mine?.confidence, mine?.reply?.before], [{ a: 8, b: 3 }, "medium", { scores: { a: 2, b: 9 }, confidence: "high" }]);
    const late = weighed(opened(), [["8,3"], ["2,9"]]);
    assert.throws(() => reply(late, "skeptic", null, "x", min(12)), /the skeptic seat gave no opinion in time/);
  });

  test("a seat reads the others only once its own scores are in", () => {
    const two = weighed(opened(), [["8,3"], ["2,9"]]);
    const task = { id: "12", title: "Order history", body: "Customers ask where their orders went." };
    const before = briefFor(two, "skeptic", task, min(3));
    assert.match(before, /^Council c1 on task #12 "Order history": your seat is skeptic \(The skeptic\)\.\nYour lens: the question itself/);
    assert.match(before, /\(a\) Only the customer\n  \(b\) The customer and support/);
    assert.match(
      before,
      /a6g council opinion 12 --seat skeptic --from "<what is true on your seat's ground, before any option: [^"]*" --a "<score> <why, in a line>" --b "<score> <why, in a line>" --confidence/
    );
    assert.doesNotMatch(before, /The other seats:/);
    assert.doesNotMatch(before, /recommend/i, "the planner's own view is no part of a brief");
    const after = briefFor(giveOpinion(two, "skeptic", scores("7,4"), min(3)), "skeptic", task, min(3));
    assert.match(after, /The other seats:\n- user \(high confidence\): \(a\) 8, \(b\) 3\./);
    assert.match(after, /a6g council revise 12 --seat skeptic .*\n  a6g council hold 12 --seat skeptic/);
  });
});

describe("what a seat can't do to a council", () => {
  test("options in any script are told apart, and scores are whole numbers", () => {
    assert.deepEqual(
      opened({ options: ["Да", "Нет"] }).options.map((o) => o.text),
      ["Да", "Нет"]
    );
    assert.throws(() => opened({ options: ["Да", "да!"] }), /is given twice/);
    const c = weighed(opened(), []);
    const give = (a: string, b: string) => giveOpinion(c, "user", { ...scores("8,3"), given: { a, b } }, min(2));
    assert.throws(() => give("4.9 worse", "3 no"), /"4\.9 worse" for \(a\) starts with no such score/);
    assert.throws(() => give("7,5 good", "3 no"), /starts with no such score/);
    assert.throws(() => give("100 reasons", "3 no"), /starts with no such score/);
    assert.deepEqual(give("7. good", "3 no").opinions[0]?.scores, { a: 7, b: 3 });
    assert.deepEqual(give("10/10 plainly right", "0 a mistake").opinions[0]?.scores, { a: 10, b: 0 });
  });

  test("a council that waited out its time isn't started again, and no option arrives once a seat has scored", () => {
    const late = arrive(opened(), "user", min(COUNCIL_LIMITS.conveneMin + 5));
    assert.equal(late.satAt, undefined);
    assert.equal(phaseOf(late, min(COUNCIL_LIMITS.conveneMin + 5)).phase, "ready");
    assert.throws(
      () => propose(late, "user", null, min(COUNCIL_LIMITS.conveneMin + 5)),
      /an option is added while the council is proposing; now the council has finished/
    );
    // A machine whose clock is behind: the options stand once one seat has scored them.
    const scored = weighed(opened({ options: ["One", "Two"] }), [["8,3"]]);
    const behind = { ...scored, proposals: scored.proposals.slice(0, 2) };
    assert.throws(() => propose(behind, "skeptic", { option: "Three", why: "x" }, min(1)), /an option is added while the council is proposing/);
  });

  test("a close that comes too soon names the seats it waits for, by what they owe", () => {
    const one = propose(propose(arrive(opened(), "user", min(1)), "user", null, min(1)), "operator", null, min(1));
    assert.throws(
      () => closeCouncil(one, { recommendation: "x", by: "planner" }, min(2)),
      /the council is still proposing: skeptic has yet to have a turn/
    );
    assert.match(councilLine(one, { id: "1" }, min(2)) ?? "", /is proposing until .*: 0 of 3 opinions in; waiting for skeptic\./);
    const split = weighed(opened(), [["8,3"], ["2,9"], ["7,4"]]);
    const held = reply(split, "user", null, "Nothing new.", min(3));
    assert.throws(
      () => closeCouncil(held, { recommendation: "x", by: "planner" }, min(3)),
      /still debating: operator, skeptic have yet to answer the others/
    );
  });

  test("a question already asked brings its own options, as many as it had; a second council keeps what the first found", () => {
    const five = ["One", "Two", "Three", "Four", "Five"];
    assert.throws(() => opened({ options: five }), /give at most 3 options/);
    assert.equal(opened({ options: five, asked: "2026-11-28T11:00:00.000Z", settles: false }).options.length, 5);
    const first = closeCouncil(weighed(opened(), [["8,3"], ["2,9"], ["7,4"]], 2), { recommendation: "x", by: "planner" }, min(30));
    const second = opened({ before: first });
    assert.deepEqual(second.earlier, { id: "c1", result: "asked", why: first.outcome?.why });
    const stood = standDown(weighed(opened(), [["8,3"], ["9,2"], ["7,4"]]), "the operator answered #1 while the council sat", "planner", min(3));
    assert.deepEqual(
      [stood.outcome?.result, stood.outcome?.verdict, stood.outcome?.moot, stood.outcome?.decision],
      ["moot", "clear", "the operator answered #1 while the council sat", undefined]
    );
    assert.equal(cameOf(stood.outcome as never), "nothing came of it: the operator answered #1 while the council sat");
    assert.throws(() => standDown(stood, "again", "planner"), /council c1 is closed already/);
  });
});

describe("the ranking", () => {
  test("an option's score weighs each seat by its weight for the topic and by how sure it was", () => {
    // user 3, operator 2, skeptic 2: (a) = (3×1×8 + 2×0.8×2 + 2×0.5×7) ÷ (3 + 1.6 + 1) × 10.
    const c = weighed(opened(), [
      ["8,3", "high"],
      ["2,9", "medium"],
      ["7,4", "low"],
    ]);
    const counted = tally(c);
    assert.deepEqual(
      counted.options.map((o) => [o.key, o.score, o.firsts]),
      [
        ["a", 61, ["user", "skeptic"]],
        ["b", 49, ["operator"]],
      ]
    );
    assert.deepEqual(
      [counted.winner, counted.ranked, counted.verdict, counted.unanimous, counted.unsure],
      ["a", ["a", "b"], "contested", false, ["skeptic"]]
    );
    assert.equal(counted.why, "2 seats (user, skeptic) ranked (a) first; 1 seat (operator) ranked (b) first");
    assert.ok(counted.options.every((o) => o.contender));
  });

  test("clear only when every seat that sat ranked the same option first, none unsure, and enough sat", () => {
    const clear = tally(weighed(opened(), [["8,3"], ["9,2"], ["7,4", "medium"]]));
    assert.deepEqual([clear.verdict, clear.winner], ["clear", "a"]);
    assert.equal(clear.why, "every seat that sat (3 of 3) ranked (a) first, and none was unsure of it");
    const unsure = tally(weighed(opened(), [["8,3"], ["9,2"], ["7,4", "low"]]));
    assert.deepEqual([unsure.verdict, unsure.why], ["contested", "every seat ranked (a) first, but skeptic wasn't sure of it"]);
    const few = tally(weighed(opened(), [["8,3"], ["9,2"]]));
    assert.deepEqual([few.verdict, few.quorum], ["no-quorum", 3]);
    assert.match(few.why, /^only 2 of the 3 seats gave an opinion, and 3 make a council/);
    assert.deepEqual([quorumOf(3), quorumOf(5)], [3, 4]);
    // A full council goes on without one seat.
    const full = weighed(opened({ stakes: "high" }), [["8,3"], ["9,2"], ["7,4"], ["8,1"]]);
    assert.equal(tally(full).verdict, "clear");
    const none = tally(opened());
    assert.deepEqual([none.verdict, none.winner, none.options.map((o) => o.contender)], ["no-quorum", null, [false, false]]);
  });

  test("the contenders are every seat's first choice and whatever is close behind; a dead heat is a tie", () => {
    // Four options, as a question already asked may bring.
    const c = weighed(opened({ options: ["One", "Two", "Three", "Four"], asked: "2026-11-28T11:00:00.000Z", settles: false }), [
      ["9,1,8,0"],
      ["2,9,8,1"],
      ["9,2,8,1"],
    ]);
    const counted = tally(c);
    assert.deepEqual(
      counted.options.map((o) => [o.key, o.score, o.contender]),
      [
        ["a", 70, true],
        ["b", 36, true],
        ["c", 80, true],
        ["d", 6, false],
      ]
    );
    assert.equal(counted.winner, "c", "nobody's first choice, and the one all three could live with");
    const heat = tally(weighed(opened({ stakes: "high", topic: "cost" }), [["9,1"], ["1,9"]]));
    assert.deepEqual([heat.tie, heat.winner], [true, "a"]);
  });
});

describe("closing a council", () => {
  test("not while seats are at work; the lead gives the one reason for the option the ranking puts first", () => {
    const c = weighed(opened(), [["8,3"], ["9,2"]]);
    assert.throws(
      () => closeCouncil(c, { recommendation: "customers expect it", by: "planner" }, min(3)),
      /the council is still weighing: skeptic has yet to give an opinion\. Close it once they have, or after .*, when it goes on without them/
    );
    const done = weighed(opened(), [["8,3"], ["9,2"], ["7,4"]]);
    assert.throws(
      () => closeCouncil(done, { recommendation: "", by: "planner" }, min(3)),
      /give the one reason for \(a\), the option the council's ranking puts first/
    );
    assert.throws(
      () => closeCouncil(done, { recommendation: "(b) support needs it", by: "planner" }, min(3)),
      /the council's ranking puts \(a\) first: --recommend gives the one reason for it\. Where you'd choose otherwise, say so in --lead/
    );
    const closed = closeCouncil(
      done,
      { recommendation: "(a) customers expect their orders to be theirs alone", lead: "Support will ask for a way in.", by: "planner" },
      min(3)
    );
    assert.deepEqual(
      [
        closed.outcome?.verdict,
        closed.outcome?.result,
        closed.outcome?.recommended,
        closed.outcome?.recommendation,
        closed.outcome?.lead,
        closed.outcome?.scores,
      ],
      ["clear", "settled", "a", "(a) customers expect their orders to be theirs alone", "Support will ask for a way in.", { a: 80, b: 30 }]
    );
    assert.equal(phaseOf(closed).phase, "closed");
    assert.throws(() => closeCouncil(closed, { recommendation: "x", by: "planner" }), /council c1 is closed already/);
    assert.match(askedBecause(closed), /^hands-on: medium stakes with low confidence is asked, and the council agreed \(every seat that sat/);
  });

  test("a split, a council too small, and what's always the operator's all go to the operator", () => {
    const split = weighed(opened(), [["8,3"], ["2,9"], ["7,4"]]);
    const held = split.seats.reduce((c, s) => reply(c, s.seat, null, "Nothing new.", min(3)), split);
    const asked = closeCouncil(held, { recommendation: "customers expect it", by: "planner" }, min(4));
    assert.deepEqual([asked.outcome?.verdict, asked.outcome?.result], ["contested", "asked"]);
    assert.match(
      askedBecause(asked),
      /is asked, and the council didn't agree \(2 seats \(user, skeptic\) ranked \(a\) first; 1 seat \(operator\) ranked \(b\) first\)$/
    );
    // Nobody came: closed after the wait, with the first option named and nothing claimed for it.
    assert.throws(
      () => closeCouncil(opened(), { recommendation: "the safer of the two", by: "planner" }, min(COUNCIL_LIMITS.conveneMin)),
      /no seat gave an opinion, so there's no ranking to follow: start the recommendation with the option you'd choose, \(a\) to \(b\)/
    );
    const empty = closeCouncil(opened(), { recommendation: "(b) the safer of the two", by: "planner" }, min(COUNCIL_LIMITS.conveneMin));
    assert.deepEqual([empty.outcome?.verdict, empty.outcome?.result, empty.outcome?.recommended], ["no-quorum", "asked", "b"]);
    assert.equal(empty.outcome?.why, "none of the 3 seats gave an opinion, and 3 make a council");
    // Every seat agrees on a change of scope the operator keeps theirs, and it's theirs all the same.
    const theirs = weighed(opened({ topic: "scope", ...settlesUnder(SCOPE_THEIRS, "scope"), rule: "the agreement always asks about scope" }), [
      ["8,3"],
      ["9,2"],
      ["7,4"],
    ]);
    const advised = closeCouncil(theirs, { recommendation: "it's what the brief asks for", by: "planner" }, min(3));
    assert.deepEqual([advised.outcome?.verdict, advised.outcome?.result], ["clear", "asked"]);
    assert.match(
      askedBecause(advised),
      /^the agreement always asks about scope: the council advises, and they decide; the council agreed \(every seat that sat/
    );
  });
});

describe("what an agreement has to be before it settles anything", () => {
  const agreed = (): Council => weighed(opened(), [["9,3"], ["8,2"], ["9,4"]]);

  test("an opinion says what it reasons from, before its reasoning: first principles, on its seat's ground", () => {
    const c = weighed(opened(), []);
    const give = (input: Partial<OpinionInput>) => giveOpinion(c, "user", { ...scores("8,3"), ...input }, min(2));
    assert.throws(
      () => give({ from: " " }),
      /say what you reason from, before any option: --from "<what is true on your seat's ground: .*First principles: not what is usual, and not what another product does/
    );
    assert.throws(() => give({ from: "x".repeat(COUNCIL_LIMITS.ground + 1) }), /keep --from to 400 characters \(it's 401\)/);
    assert.throws(() => give({ theirs: "x".repeat(161) }), /keep --theirs to 160 characters/);
    assert.throws(() => give({ unknown: "x".repeat(161) }), /keep --unknown to 160 characters/);
    const given = give({ from: "  Orders are kept by customer; the direction puts trust first.  ", unknown: "  whether support reads orders daily " })
      .opinions[0];
    assert.deepEqual(
      [given?.ground, given?.unknown, given?.theirs],
      ["Orders are kept by customer; the direction puts trust first.", "whether support reads orders daily", undefined]
    );
    // Each seat is given the questions that take it there, with its brief.
    assert.deepEqual(Object.keys(SEAT_FIRST).sort(), [...SEATS].sort());
    for (const seat of SEATS) assert.ok(SEAT_FIRST[seat].length >= 3, seat);
    const brief = briefFor(c, "skeptic", { id: "1", title: "t", body: "" }, min(2));
    assert.match(
      brief,
      /Reason from first principles, on your seat's ground: down to what is true, then up to what a right answer must do, and only then to the options\.\n {2}- What is the problem behind the question/
    );
    // What the others reasoned from is read with their reasoning, once this seat may read it.
    const all = agreed();
    assert.match(
      councilText(all, { id: "1", title: "t" }),
      /\n {4}reasons from: The direction puts customers' trust first; orders are kept by customer\.\n/
    );
  });

  test("one seat says the question is the operator's, whatever the ranking: the council agrees, and doesn't settle", () => {
    const WHY = "It reverses what the brief says about who sees orders.";
    const sent = { ...agreed(), opinions: agreed().opinions.map((o) => (o.seat === "operator" ? { ...o, theirs: WHY } : o)) };
    const counted = tally(sent);
    assert.deepEqual([counted.verdict, counted.theirs], ["clear", [{ seat: "operator", why: WHY }]]);
    assert.equal(
      counted.why,
      `every seat that sat (3 of 3) ranked (a) first, and none was unsure of it; the operator seat asked that the operator decide (${WHY})`
    );
    const closed = closeCouncil(sent, { recommendation: "customers expect it", by: "planner" }, min(3));
    assert.deepEqual([closed.outcome?.verdict, closed.outcome?.result], ["clear", "asked"]);
    assert.match(askedBecause(closed), /and the council agreed \(.*; the operator seat asked that the operator decide \(It reverses what the brief says/);
    assert.equal(closeCouncil(agreed(), { recommendation: "x", by: "planner" }, min(3)).outcome?.result, "settled", "with no such seat, it settles");
    // Said with the opinion, or once it has read the others; and not taken back.
    const split = weighed(opened(), [["9,6"], ["4,9"], ["3,8"]]);
    const held = reply(split, "user", null, "Trust comes first.", min(4), { theirs: WHY });
    assert.equal(held.opinions[0]?.theirs, WHY);
    assert.equal(reply(held, "operator", scores("8,3"), "The user seat is right.", min(4)).opinions[0]?.theirs, WHY);
    const kept = giveOpinion(weighed(opened(), []), "user", { ...scores("8,3"), theirs: WHY }, min(2));
    const debated = giveOpinion(giveOpinion(kept, "operator", scores("3,9"), min(2)), "skeptic", scores("7,4"), min(2));
    assert.equal(reply(debated, "user", scores("7,5", "medium"), "Still mine.", min(3)).opinions[0]?.theirs, WHY, "a revision doesn't take it back");
    // The last question is put to settle: not where a seat has sent it up.
    const asked = reply(
      reply(
        reply(split, "user", null, "x", min(4), { wants: { key: "b", change: "support sees one order" }, theirs: WHY }),
        "operator",
        null,
        "x",
        min(4)
      ),
      "skeptic",
      null,
      "x",
      min(5)
    );
    assert.equal(amendmentOf(asked), null);
    assert.equal(phaseOf(asked, min(5)).phase, "ready");
  });

  test("every seat ranks one option first while another is close behind: it settles, and says how close it was", () => {
    const near = weighed(opened(), [["8,7"], ["8,7"], ["8,7"]]);
    const counted = tally(near);
    assert.deepEqual([counted.unanimous, counted.verdict, counted.options.map((o) => o.score)], [true, "clear", [80, 70]]);
    assert.equal(counted.why, "every seat that sat (3 of 3) ranked (a) first, and none was unsure of it; (b) was close behind, 80 to 70");
    assert.equal(closeCouncil(near, { recommendation: "x", by: "planner" }, min(3)).outcome?.result, "settled");
    // Eleven points clear, and nothing is said of it.
    const clear = tally(weighed(opened(), [["9,7"], ["9,8"], ["9,8"]]));
    assert.deepEqual([clear.verdict, clear.options.map((o) => o.score)], ["clear", [90, 76]]);
    assert.doesNotMatch(clear.why, /close behind/);
  });

  test("what a seat couldn't check is kept, and stops nothing", () => {
    const c = {
      ...agreed(),
      opinions: agreed().opinions.map((o) => (o.seat === "skeptic" ? { ...o, unknown: "whether support reads orders daily" } : o)),
    };
    assert.deepEqual(tally(c).unknowns, [{ seat: "skeptic", what: "whether support reads orders daily" }]);
    assert.equal(closeCouncil(c, { recommendation: "x", by: "planner" }, min(3)).outcome?.result, "settled");
    assert.match(councilText(c, { id: "1", title: "t" }), /\n {4}couldn't check: whether support reads orders daily/);
  });

  test("an overturn tightens it: the council only advises on that topic until the operator sets it again", () => {
    assert.deepEqual(settlesUnder(DEFAULT_AGREEMENT, "scope", null), { settles: true });
    const tightened = settlesUnder(DEFAULT_AGREEMENT, "scope", "d7");
    assert.equal(tightened.settles, false);
    assert.equal(
      tightened.advises,
      "the operator overturned d7, which a council had settled on scope: the council advises on scope, and they decide, until they set it again in their agreement"
    );
    // What's always theirs says so first; a guarded topic is tightened like any other.
    assert.match(settlesUnder(DEFAULT_AGREEMENT, "direction", "d7").advises ?? "", /direction is always the operator's/);
    assert.match(settlesUnder(DEFAULT_AGREEMENT, "privacy", "d7").advises ?? "", /the operator overturned d7, which a council had settled on privacy/);
  });
});

describe("a gap the seats say how to close", () => {
  // Three seats (user, operator, skeptic) on two options: two rank (b) first, the user (a).
  const split = (): Council => weighed(opened(), [["9,6"], ["4,9"], ["3,8"]]);
  const CHANGE = "support sees an order only while its ticket is open";
  const debated = (wants: { key: string; change: string } | null = { key: "b", change: CHANGE }): Council => {
    const held = reply(split(), "user", null, "Trust still comes first for this seat.", min(4), wants ? { wants } : {});
    return reply(reply(held, "operator", null, "Support needs it daily.", min(4)), "skeptic", null, "Nothing new.", min(5));
  };

  test("a seat names the one change that would make another option its first choice; never its own first, and one line", () => {
    assert.deepEqual(debated().opinions[0]?.reply?.wants, { key: "b", change: CHANGE });
    // It's read after "with", so a leading one goes, and the full stop.
    assert.equal(debated({ key: "B", change: `  With ${CHANGE}. ` }).opinions[0]?.reply?.wants?.change, CHANGE);
    const say = (wants: { key: string; change: string }) => () => reply(split(), "user", null, "x", min(4), wants ? { wants } : {});
    assert.throws(say({ key: "a", change: "anything" }), /\(a\) is your first choice as it stands: --if-<letter> names a change to an option that isn't/);
    assert.throws(say({ key: "f", change: "anything" }), /there's no option \(f\)/);
    assert.throws(say({ key: "b", change: " " }), /say the one change that would make \(b\) your first choice, in a line: --if-b/);
    assert.throws(
      say({ key: "b", change: "x".repeat(COUNCIL_LIMITS.change + 1) }),
      /keep the change to 120 characters \(it's 121\): one change, not another option/
    );
    // Revising to another first choice, a change is still for one it doesn't rank first.
    assert.throws(
      () => reply(split(), "user", scores("5,9", "medium"), "The operator seat is right.", min(4), { wants: { key: "b", change: CHANGE } }),
      /\(b\) is your first choice as it stands/
    );
  });

  test("when every seat that differs names a change for the option that leads, each seat is asked once whether it takes it so", () => {
    const c = debated();
    assert.deepEqual(amendmentOf(c), { key: "b", changes: [{ seat: "user", change: CHANGE }] });
    assert.deepEqual(phaseOf(c, min(5)), { phase: "confirming", until: min(5 + COUNCIL_LIMITS.confirmMin) });
    assert.throws(
      () => closeCouncil(c, { recommendation: "x", by: "planner" }, min(6)),
      /the council is still confirming: user, operator, skeptic have yet to answer the last question/
    );
    // No such round when the seat that differs named none; and none yet while the others are still answering.
    assert.equal(amendmentOf(debated(null)), null);
    assert.equal(phaseOf(debated(null), min(5)).phase, "ready");
    const early = reply(split(), "user", null, "x", min(4), { wants: { key: "b", change: CHANGE } });
    assert.equal(phaseOf(early, min(4)).phase, "debating");
    assert.equal(tally(early).amended, undefined, "the question isn't counted before it's put");
    // Nor when two options lead together, or the seat named its change for an option that doesn't lead.
    const other = weighed(opened({ options: ["One", "Two", "Three"] }), [["9,6,2"], ["4,9,3"], ["3,8,5"]]);
    const elsewhere = reply(
      reply(reply(other, "user", null, "x", min(4), { wants: { key: "c", change: CHANGE } }), "operator", null, "x", min(4)),
      "skeptic",
      null,
      "x",
      min(5)
    );
    assert.equal(amendmentOf(elsewhere), null);
    assert.equal(phaseOf(elsewhere, min(5)).phase, "ready");
    // What a seat reads then, and what it can't do.
    const asked = nextFor(c, "operator", "1", min(5));
    assert.match(
      asked,
      /^One last question\. The seats didn't all rank \(b\) first, and each that didn't said what would make it their first choice:\n {2}\(b\) The customer and support\n {6}with, from the user seat: support sees an order only while its ticket is open\nWould \(b\), so changed, be your first choice/
    );
    assert.match(asked, /a6g council confirm 1 --seat operator --accept --confidence low\|medium\|high --why/);
    assert.match(
      briefFor(c, "operator", { id: "1", title: "t", body: "" }, min(5)),
      /would rank \(b\) first with: support sees an order only while its ticket is open/
    );
    assert.throws(() => confirm(c, "user", { accepts: true, text: "x" }, min(6)), /say how sure you'd be of it as your first choice/);
    assert.throws(() => confirm(c, "user", { accepts: false, text: " " }, min(6)), /say what the change leaves wrong, or makes worse/);
    assert.throws(() => confirm(c, "risk", { accepts: true, confidence: "high", text: "x" }, min(6)), /the risk seat isn't on this council/);
    assert.throws(
      () => confirm(debated(null), "user", { accepts: true, confidence: "high", text: "x" }, min(6)),
      /a seat answers the last question only when the council asks one/
    );
    const once = confirm(c, "user", { accepts: true, confidence: "high", text: "With that, it's what customers would expect." }, min(6));
    assert.throws(() => confirm(once, "user", { accepts: false, text: "x" }, min(6)), /the user seat has answered already/);
    assert.match(nextFor(once, "user", "1", min(6)), /^You've answered\. End your turn with one line/);
  });

  test("every seat takes it, none unsure: the council has agreed, and settles on the option with its change", () => {
    const yes = (c: Council, seat: string, confidence = "high"): Council => confirm(c, seat, { accepts: true, confidence, text: "It would." }, min(6));
    const all = yes(yes(yes(debated(), "user"), "operator"), "skeptic", "medium");
    assert.equal(phaseOf(all, min(6)).phase, "ready");
    const counted = tally(all);
    assert.deepEqual(
      [counted.verdict, counted.winner, counted.amended?.accepted, counted.amended?.declined],
      ["clear", "b", ["user", "operator", "skeptic"], []]
    );
    assert.equal(
      counted.why,
      "every seat that sat (3 of 3) took (b) as its first choice with “support sees an order only while its ticket is open” (asked for by the user seat), and none was unsure of it"
    );
    const closed = closeCouncil(all, { recommendation: "support can still help, and only when asked", by: "planner" }, min(7));
    assert.deepEqual([closed.outcome?.verdict, closed.outcome?.result, closed.outcome?.recommended], ["clear", "settled", "b"]);
    assert.equal(settledOn(closed), "The customer and support, with: support sees an order only while its ticket is open");
    assert.deepEqual(closed.outcome?.amended?.changes, [{ seat: "user", change: CHANGE }]);
    // The scores stay as each seat gave them: the last round changes who'd take it, not what it scored.
    assert.deepEqual(closed.outcome?.scores, tallyOfScores(debated()));
    assert.match(
      councilText(closed, { id: "1", title: "t" }),
      /would rank \(b\) first with: support sees an order[\s\S]*asked to take it so changed: would \(high confidence\): It would\./
    );
    // One that only advises still goes to the operator, as agreed.
    const advised = closeCouncil(
      { ...all, settles: false, advises: "privacy is always the operator's (Article 3)" },
      { recommendation: "x", by: "planner" },
      min(7)
    );
    assert.deepEqual([advised.outcome?.verdict, advised.outcome?.result], ["clear", "asked"]);
    assert.match(askedBecause(advised), /the council agreed \(every seat that sat \(3 of 3\) took \(b\) as its first choice with/);
    // A plain result is the option as it stood.
    const plain = closeCouncil(weighed(opened(), [["8,3"], ["9,2"], ["7,4"]]), { recommendation: "x", by: "planner" }, min(3));
    assert.equal(settledOn(plain), "Only the customer");
  });

  test("a seat that declines, isn't sure, or doesn't answer in time leaves it the operator's, with who would and who wouldn't", () => {
    const c = debated();
    const yes = (from: Council, seat: string, confidence = "high"): Council =>
      confirm(from, seat, { accepts: true, confidence, text: "It would." }, min(6));
    const no = confirm(yes(yes(c, "user"), "skeptic"), "operator", { accepts: false, text: "Support needs the whole history, not one ticket's." }, min(6));
    const declined = tally(no);
    assert.deepEqual([declined.verdict, declined.amended?.declined], ["contested", ["operator"]]);
    assert.equal(
      declined.why,
      "2 seats (operator, skeptic) ranked (b) first; 1 seat (user) ranked (a) first; asked whether they'd take (b) with “support sees an order only while its ticket is open”: user, skeptic would; operator wouldn't"
    );
    assert.equal(closeCouncil(no, { recommendation: "x", by: "planner" }, min(7)).outcome?.result, "asked");
    assert.equal(
      settledOn(closeCouncil(no, { recommendation: "x", by: "planner" }, min(7))),
      "The customer and support",
      "not taken by all: the option as it stood"
    );
    // Unsure of it so changed.
    const unsure = tally(yes(yes(yes(c, "user", "low"), "operator"), "skeptic"));
    assert.deepEqual([unsure.verdict, unsure.unsure], ["contested", ["user"]]);
    assert.match(unsure.why, /: user, operator, skeptic would; user unsure of it$/);
    // The window passes with one answer missing: ready, and not agreed.
    const late = yes(yes(c, "user"), "operator");
    assert.equal(phaseOf(late, min(7)).phase, "confirming");
    assert.equal(phaseOf(late, min(5 + COUNCIL_LIMITS.confirmMin)).phase, "ready");
    assert.match(tally(late).why, /: user, operator would; skeptic didn't answer$/);
    assert.equal(tally(late).verdict, "contested");
  });
});

// --- The commands ----------------------------------------------------------------------------------------------------

function setup(raw: RawTeam = baseTeam({ board: "tasks", roles: { planner: {}, builder: {}, reviewer: {}, approver: {}, councillor: {} } })) {
  const home = makeRepo(raw);
  const run = tmp("a6g-run-");
  const as = (role: string | null, cwd = home) => ({
    cwd,
    env: role ? { A6G_HOME_DIR: home, A6G_TEAM: "fixture", A6G_ROLE: role, A6G_RUN: run } : { A6G_RUN: run },
  });
  const store = () => fileStore(run, "fixture");
  const task = async (id = "1"): Promise<Task> => (await store().tasks.get(id)) as Task;
  return { home, run, as, store, task };
}
const OPEN = (id: string, topic: string, stakes: string, confidence: string): string[] => [
  "council",
  "open",
  id,
  "--topic",
  topic,
  "--stakes",
  stakes,
  "--confidence",
  confidence,
  "--headline",
  "Who sees a customer's past orders?",
  "--options",
  "Only the customer | The customer and support",
  "--reason",
  "Who sees an order decides what support can do.",
];
// A seat's turn at the options, adding none: the skeptic says why.
const PASS = (id: string, seat: string): string[] => [
  "council",
  "propose",
  id,
  "--seat",
  seat,
  "--none",
  ...(seat === "skeptic" ? ["--why", NOTHING] : []),
];
const OPINION = (seat: string, a: string, b: string, confidence = "high", id = "1"): string[] => [
  "council",
  "opinion",
  id,
  "--seat",
  seat,
  "--a",
  `${a} customers expect it`,
  "--b",
  `${b} support would see everything`,
  "--confidence",
  confidence,
  "--why",
  "The direction puts customers' trust first.",
  "--from",
  "The direction puts customers' trust first; orders are kept by customer.",
];
// Hands-on, so a product question at medium stakes is asked and three seats sit.
const handsOn = (store: ReturnType<typeof fileStore>) =>
  store.controls.create(agreementControl("fixture", OPERATOR, { level: "hands-on", topics: {}, notes: "" }));

describe("a6g council", () => {
  test("a team without councillors has no council, and its planner raises a question as before", async () => {
    const { as, task } = setup(baseTeam({ board: "tasks" }));
    await a6g(["task", "add", "Order history"], as("planner"));
    const refused = await a6g(OPEN("1", "product", "high", "low"), as("planner"));
    assert.equal(refused.code, 2);
    assert.match(refused.out, /council: this team has no council: its rules give it no councillors/);
    const raised = await a6g(
      [
        "task",
        "status",
        "1",
        "question",
        "--topic",
        "product",
        "--stakes",
        "high",
        "--confidence",
        "low",
        "--headline",
        "Who sees past orders?",
        "--recommend",
        "only the customer",
        "--reason",
        "it's theirs",
      ],
      as("planner")
    );
    assert.equal(raised.code, 0, raised.out);
    assert.equal((await task()).status, "question");
  });

  test("with a council, the planner's question goes there first, and only the planner opens one", async () => {
    const { as, store } = setup();
    await a6g(["task", "add", "Order history"], as("planner"));
    const direct = await a6g(
      [
        "task",
        "status",
        "1",
        "question",
        "--topic",
        "product",
        "--stakes",
        "high",
        "--confidence",
        "low",
        "--headline",
        "Who sees past orders?",
        "--recommend",
        "x",
        "--reason",
        "y",
      ],
      as("planner")
    );
    assert.equal(direct.code, 2);
    assert.match(direct.out, /on this team a question goes to the council first: a6g council open 1 --topic/);
    assert.match((await a6g(OPEN("1", "product", "high", "low"), as("builder"))).out, /the planner opens a council; you're the builder/);
    // What the agreement leaves to the team needs no council.
    assert.match(
      (await a6g(OPEN("1", "product", "medium", "low"), as("planner"))).out,
      /under the working agreement this one is yours to decide \(balanced: medium stakes with low confidence is decided and flagged\), so it needs no council/
    );
    assert.match((await a6g(["council", "open", "1", "--topic", "product"], as("planner"))).out, /say what a wrong call would cost: --stakes/);
    const open = await a6g(OPEN("1", "product", "high", "low"), as("planner"));
    assert.equal(open.code, 0, open.out);
    assert.match(open.out, /^Council c1 opened on #1: 5 seats for a product question at high stakes\.\n {2}user \(The people who use it, weight 3\)/);
    assert.match(open.out, /each briefed with nothing but: "Council on task 1, seat: <seat>"/);
    assert.match(open.out, /If every seat ranks the same option first, none unsure, it's settled/);
    // One council at a time.
    await a6g(["task", "add", "Refunds"], as("planner"));
    assert.match((await a6g(OPEN("2", "product", "high", "low"), as("planner"))).out, /council c1 is sitting on #1: one council at a time/);
    await store().close();
  });

  test("every seat ranks the same option first: settled, recorded in the decision log and flagged, and never asked", async () => {
    const { home, as, store, task } = setup();
    await handsOn(store());
    await a6g(["task", "add", "Order history"], as("planner"));
    assert.equal((await a6g(OPEN("1", "product", "medium", "low"), as("planner"))).code, 0);
    // A member arrives, reads its brief and passes on adding an option.
    assert.match((await a6g(["council", "brief", "1"], as("councillor"))).out, /say which seat is yours, as your brief names it: --seat <seat>/);
    assert.match((await a6g(["council", "brief", "1", "--seat", "risk"], as("councillor"))).out, /the risk seat isn't on this council/);
    assert.match(
      (await a6g(["council", "brief", "1", "--seat", "user"], as("planner"))).out,
      /the council's seats are its councillors'; you're the planner/
    );
    const brief = await a6g(["council", "brief", "1", "--seat", "user"], as("councillor"));
    assert.match(brief.out, /your seat is user \(The people who use it\)\.\nYour lens: what each option changes for the people who use the product/);
    // Its seat's first principles under its lens, and the turn at the options that starts from them.
    assert.match(
      brief.out,
      /Reason from first principles, on your seat's ground: .*\n {2}- Who is the person, exactly, and what are they trying to get done at that moment\?/
    );
    assert.match(brief.out, /Now, before you score anything: from your seat's first principles \(above\), what must a right answer do\?/);
    assert.ok((await task()).council?.satAt, "the first brief starts the clock");
    assert.match(
      (await a6g(["council", "propose", "1", "--seat", "user"], as("councillor"))).out,
      /add one option the others leave out .*, or say nothing is missing \(--none\)/
    );
    for (const seat of ["user", "operator", "skeptic"]) {
      const passed = await a6g(PASS("1", seat), as("councillor"));
      assert.equal(passed.code, 0, passed.out);
    }
    // The options are settled: a wait returns at once, with what to do.
    const next = await a6g(["council", "wait", "1", "--seat", "user"], as("councillor"));
    assert.match(next.out, /Now: reason from your seat's first principles, then score every option against what they show/);
    assert.match(
      (await a6g(["council", "close", "1", "--recommend", "x"], as("planner"))).out,
      /the council is still weighing: user, operator, skeptic have yet to give an opinion/
    );
    for (const [seat, a, b] of [
      ["user", "9", "2"],
      ["operator", "8", "3"],
      ["skeptic", "7", "4"],
    ] as const)
      assert.equal((await a6g(OPINION(seat, a, b), as("councillor"))).code, 0);
    assert.match(
      (await a6g(["council", "wait", "1", "--seat", "skeptic"], as("councillor"))).out,
      /The council has finished: the planner closes it\. End your turn with one line and no more: your seat, your first choice, your confidence\./
    );
    // The stakes aren't low: the close needs how it's undone.
    const noUndo = await a6g(["council", "close", "1", "--recommend", "customers expect their orders to be theirs alone"], as("planner"));
    assert.match(noUndo.out, /the council agreed on \(a\), so it's settled and recorded for the operator to review: say how it's undone/);
    assert.equal((await task()).council?.outcome, undefined, "nothing was closed by the refused command");
    const closed = await a6g(
      ["council", "close", "1", "--recommend", "customers expect their orders to be theirs alone", "--undo", "revert the order page's filter"],
      as("planner")
    );
    assert.equal(closed.code, 0, closed.out);
    assert.match(
      closed.out,
      /^Settled by the council: \(a\) Only the customer\. every seat that sat \(3 of 3\) ranked \(a\) first, and none was unsure of it\.\nRecorded as d1, flagged for the operator/
    );
    const after = await task();
    assert.deepEqual(
      [after.status, after.council?.outcome?.result, after.council?.outcome?.decision, after.ask ?? null],
      ["proposed", "settled", "d1", null]
    );
    const made = await store().decisions.get("d1");
    assert.deepEqual(
      [made?.route, made?.decision, made?.because, made?.options, made?.undo, made?.tasks, made?.council?.id, made?.council?.opinions.length],
      [
        "tell",
        "Only the customer",
        "customers expect their orders to be theirs alone",
        ["Only the customer", "The customer and support"],
        "revert the order page's filter",
        ["1"],
        "c1",
        3,
      ]
    );
    assert.match(made?.rule ?? "", /^the agreement asks, and the council settled it: every seat that sat \(3 of 3\) ranked \(a\) first/);
    assert.match(
      readFileSync(join(home, ".a6g", "decisions.md"), "utf8"),
      /- Who sees a customer's past orders → Only the customer\. Because customers expect their orders to be theirs alone\. \(planner, d1, task 1\)\n$/
    );
    assert.match((await a6g(["task", "show", "1"], as("planner"))).out, /council c1: settled by the council \(d1\): every seat that sat/);
    assert.match((await a6g(["council", "list"], as("planner"))).out, /^#1 c1 product · settled by the council \(d1\): every seat/);
  });

  test("the seats split: they answer each other once, and it's raised to the operator with each option's score", async () => {
    const { as, store, task } = setup();
    await handsOn(store());
    await a6g(["task", "add", "Order history"], as("planner"));
    await a6g(OPEN("1", "product", "medium", "low"), as("planner"));
    // The skeptic adds the option nobody listed.
    const added = await a6g(
      ["council", "propose", "1", "--seat", "skeptic", "--option", "Neither yet: show orders by email", "--why", "Nobody has asked for an order page."],
      as("councillor")
    );
    assert.match(added.out, /^Added as \(c\): Neither yet: show orders by email\. Every seat weighs it with the rest\./);
    for (const seat of ["user", "operator"]) await a6g(PASS("1", seat), as("councillor"));
    const withC = (seat: string, a: string, b: string, c: string): string[] => [...OPINION(seat, a, b), "--c", `${c} it puts the page off`];
    assert.match((await a6g(OPINION("user", "9", "2"), as("councillor"))).out, /score every option.*\(\(c\) has none\)/);
    await a6g(withC("user", "9", "2", "4"), as("councillor"));
    await a6g(withC("operator", "3", "9", "2"), as("councillor"));
    const last = await a6g(withC("skeptic", "6", "3", "8"), as("councillor"));
    // The last opinion in opens the debate: the others' reasoning first, then what to do with it.
    assert.match(
      last.out,
      /^Your opinion is recorded\.\n\nCouncil c1 on task #1 [\s\S]*\nThe other seats:\n- user \(high confidence\)[\s\S]*\n\nThe seats didn't agree\. Read the others' reasoning above, once, then answer\./
    );
    assert.match(
      last.out,
      /If another option would be your first choice with one change to it .*: --if-<its letter> "<the change, as it would read after 'with': about 15 words; 120 characters at most>"/
    );
    // The wait shows the others, and the debate takes one answer each.
    const read = await a6g(["council", "wait", "1", "--seat", "user"], as("councillor"));
    assert.match(read.out, /The other seats:\n- operator \(high confidence\): \(a\) 3, \(b\) 9, \(c\) 2\./);
    assert.equal((await a6g(["council", "hold", "1", "--seat", "user", "--why", "Support's convenience doesn't outweigh it."], as("councillor"))).code, 0);
    assert.match((await a6g(["council", "hold", "1", "--seat", "user", "--why", "again"], as("councillor"))).out, /has answered the others already/);
    await a6g(["council", "hold", "1", "--seat", "operator", "--why", "The direction names support."], as("councillor"));
    const revised = await a6g(
      [
        "council",
        "revise",
        "1",
        "--seat",
        "skeptic",
        "--a",
        "8 the user seat is right",
        "--b",
        "3 as before",
        "--c",
        "5 it only delays",
        "--confidence",
        "medium",
        "--why",
        "The user seat showed people do ask for it.",
      ],
      as("councillor")
    );
    assert.match(revised.out, /^Your new scores are recorded\.\nThe council has finished: the planner closes it\. End your turn with one line/);
    assert.match((await a6g(["council", "show", "1"], as("planner"))).out, /Council c1 on #1 "Order history" \(product, medium stakes\): ready\n/);
    const closed = await a6g(["council", "close", "1", "--recommend", "(a) customers expect their orders to be theirs alone"], as("planner"));
    assert.equal(closed.code, 0, closed.out);
    assert.match(
      closed.out,
      /^Raised to the operator: Who sees a customer's past orders\?\nThe council didn't settle it: 2 seats \(user, skeptic\) ranked \(a\) first; 1 seat \(operator\) ranked \(b\) first\.\n {2}\(a\) Only the customer: \d+ \(recommended\)/
    );
    const asked = await task();
    assert.equal(asked.status, "question");
    assert.deepEqual(
      [asked.ask?.council, asked.ask?.headline, asked.ask?.options, asked.ask?.recommendation, asked.ask?.topic, asked.ask?.by],
      [
        "c1",
        "Who sees a customer's past orders?",
        ["Only the customer", "The customer and support", "Neither yet: show orders by email"],
        "(a) customers expect their orders to be theirs alone",
        "product",
        "planner",
      ]
    );
    assert.match(asked.ask?.rule ?? "", /^hands-on: medium stakes with low confidence is asked, and the council didn't agree/);
    assert.equal(asked.council?.opinions.find((o) => o.seat === "skeptic")?.reply?.held, false);
    assert.equal((await store().decisions.all()).length, 0, "nothing was decided for the operator");
    // Asked as the council weighed it: not set again by hand, and no third council.
    assert.match(
      (
        await a6g(
          ["task", "ask", "1", "--headline", "Other?", "--recommend", "(b) x", "--reason", "y", "--options", "One | Two", "--builds", "none"],
          as("planner")
        )
      ).out,
      /#1 is asked as council c1 weighed it: its options and its recommendation are the council's/
    );
    assert.equal(unweighed([asked]).length, 0);
  });

  test("the seats say how their gap could be closed, each takes the option so changed, and the council settles on it as changed", async () => {
    const { as, store, task } = setup();
    await a6g(["task", "add", "Order history"], as("planner"));
    await handsOn(store());
    assert.equal((await a6g(OPEN("1", "product", "medium", "low"), as("planner"))).code, 0);
    const seats = ["user", "operator", "skeptic"];
    for (const seat of seats) await a6g(PASS("1", seat), as("councillor"));
    await a6g(OPINION("user", "9", "6"), as("councillor"));
    await a6g(OPINION("operator", "4", "9"), as("councillor"));
    await a6g(OPINION("skeptic", "3", "8"), as("councillor"));
    const hold = (seat: string, ...more: string[]) =>
      a6g(["council", "hold", "1", "--seat", seat, "--why", "Nothing new for this seat.", ...more], as("councillor"));
    // One change, for one option that isn't the seat's own first.
    assert.match((await hold("user", "--if-a", "x", "--if-b", "y")).out, /name one change, for one option: --if-a and --if-b are two/);
    assert.match((await hold("user", "--if-a", "x")).out, /\(a\) is your first choice as it stands/);
    const wanted = await hold("user", "--if-b", "support sees an order only while its ticket is open");
    assert.match(wanted.out, /^Held\.\nYou've answered the others\. Wait for theirs: a6g council wait 1 --seat user/);
    assert.match(
      (await a6g(["council", "confirm", "1", "--seat", "user", "--accept", "--confidence", "high", "--why", "x"], as("councillor"))).out,
      /a seat answers the last question only when the council asks one/
    );
    await hold("operator");
    // The last answer in opens the last round, and says so.
    const last = await hold("skeptic");
    assert.match(
      last.out,
      /^Held\.\nOne last question\. The seats didn't all rank \(b\) first[\s\S]*with, from the user seat: support sees an order only while its ticket is open/
    );
    assert.match((await a6g(["council", "show", "1"], as("planner"))).out, /\): confirming until .*\n[\s\S]*user \(weight 3; held\)/);
    assert.match(
      (await a6g(["council", "close", "1", "--recommend", "x", "--undo", "y"], as("planner"))).out,
      /the council is still confirming: user, operator, skeptic have yet to answer the last question/
    );
    // A seat that waits is told the question; each answers once.
    const told = await a6g(["council", "wait", "1", "--seat", "operator"], as("councillor"));
    assert.match(told.out, /^One last question\.[\s\S]*a6g council confirm 1 --seat operator --decline --why/);
    const answer = (seat: string, ...how: string[]) => a6g(["council", "confirm", "1", "--seat", seat, ...how], as("councillor"));
    assert.match((await answer("operator")).out, /say one: a6g council confirm 1 --seat operator --accept/);
    assert.match((await answer("operator", "--accept", "--why", "It would.")).out, /say how sure you'd be of it as your first choice/);
    assert.match(
      (await answer("user", "--accept", "--confidence", "high", "--why", "With that, it would.")).out,
      /^Taken\.\nYou've answered\. End your turn/
    );
    assert.match((await answer("user", "--decline", "--why", "x")).out, /the user seat has answered already/);
    for (const seat of ["operator", "skeptic"])
      assert.match((await answer(seat, "--accept", "--confidence", "high", "--why", "With that, it would.")).out, /^Taken\.\n/);
    assert.match((await a6g(["council", "wait", "1", "--seat", "user"], as("councillor"))).out, /^The council has finished: the planner closes it\./);

    const closed = await a6g(
      ["council", "close", "1", "--recommend", "support can still help, and only when asked", "--undo", "show orders to the customer only"],
      as("planner")
    );
    assert.match(
      closed.out,
      /^Settled by the council: \(b\) The customer and support, with: support sees an order only while its ticket is open\. every seat that sat \(3 of 3\) took \(b\) as its first choice with “support sees an order only while its ticket is open” \(asked for by the user seat\), and none was unsure of it\./
    );
    const [made] = await store().decisions.all();
    assert.equal(made?.decision, "The customer and support, with: support sees an order only while its ticket is open");
    assert.deepEqual(made?.council?.outcome?.amended?.accepted, seats);
    assert.equal((await task()).council?.outcome?.result, "settled");
    assert.match(
      (await task()).history.map((e) => e.what).join("\n"),
      /council: the user seat held, and named a change for \(b\)\n[\s\S]*council: the skeptic seat took the change/
    );
  });

  test("what's always the operator's reaches them however the council votes; what the approver sends up waits for the council, which settles it or raises it", async () => {
    const { as, task, store } = setup();
    await a6g(["task", "add", "Sell in a third market"], as("planner"));
    // The operator keeps changes of scope theirs (the default leaves them to the council).
    await store().controls.create(agreementControl("fixture", OPERATOR, SCOPE_THEIRS));
    const open = await a6g(OPEN("1", "scope", "low", "high"), as("planner"));
    assert.match(open.out, /It advises \(the agreement always asks about scope: the council advises, and they decide\)/);
    for (const seat of ["operator", "business", "skeptic"]) await a6g(PASS("1", seat), as("councillor"));
    for (const seat of ["operator", "business", "skeptic"]) await a6g(OPINION(seat, "9", "2"), as("councillor"));
    const closed = await a6g(["council", "close", "1", "--recommend", "it's what the brief asks for"], as("planner"));
    assert.match(
      closed.out,
      /^Raised to the operator: .*\nThe council agreed, and it's theirs all the same: every seat that sat \(3 of 3\) ranked \(a\) first/
    );
    assert.deepEqual([(await task()).status, (await task()).council?.outcome?.result], ["question", "asked"]);

    // The approver sends a proposal up: the council takes the question as it was asked, and its ranking joins it.
    await a6g(["task", "add", "A loyalty scheme", "--kind", "feature"], as("planner"));
    await a6g(
      [
        "task",
        "score",
        "2",
        "--pain",
        "2",
        "--reach",
        "2",
        "--revenue",
        "2",
        "--wow",
        "1",
        "--distribution",
        "1",
        "--leverage",
        "1",
        "--urgency",
        "1",
        "--risk",
        "0",
        "--confidence",
        "hunch",
        "--size",
        "L",
        "--why",
        "repeat buyers",
        "--asked",
        "the operator",
        "--simplify",
        "a discount code",
        "--simplest",
        "points per order",
        "--headline",
        "Reward customers who come back?",
      ],
      as("planner")
    );
    const escalated = await a6g(
      [
        "task",
        "escalate",
        "2",
        "--headline",
        "Reward customers who come back?",
        "--options",
        "Yes, points per order | Not until checkout is done",
        "--builds",
        "a",
        "--drops",
        "b",
        "--recommend",
        "(b) checkout comes first",
        "--reason",
        "Size L is over what I approve.",
        "--topic",
        "product",
      ],
      as("approver")
    );
    assert.equal(escalated.code, 0, escalated.out);
    // It isn't with the operator: it's held on the task for the planner, whose council weighs it first.
    assert.match(escalated.out, /^task 2: sent up\. It isn't with the operator yet: the planner puts it to the council \(a6g council open 2\)/);
    const held = await task("2");
    assert.deepEqual([held.status, held.ask ?? null, held.sentUp?.by, held.sentUp?.topic], ["researching", null, "approver", "product"]);
    assert.match(held.sentUp?.rule ?? "", /^the approval rules: size L is over this team's M /);
    assert.match(
      (await a6g(["task", "show", "2"], as("planner"))).out,
      /sent up by the approver, for the council first \(it isn't with the operator\): Reward customers who come back\?\n {2}\(a\) Yes, points per order.*\n {2}\(b\) Not until checkout is done.*\n {2}why: Size L is over what I approve\.\n {2}the approver recommends: \(b\) checkout comes first\n {2}sent up because: the approval rules: size L/
    );
    assert.match(
      summary([held], { approval: "thresholds", now: Date.parse(held.sentUp?.at ?? "") + 42 * 60_000 }),
      /Sent up by the approver, for the council before the operator: #2 «Reward customers who come back\?» \(42 min\)\. Open the council on each/
    );
    assert.doesNotMatch(summary([held], { approval: "thresholds" }), /Proposals for the approver/);
    // The council opens on it as it was sent: the approver's headline, options and case, and its topic.
    assert.match(
      (await a6g(["council", "open", "2", "--stakes", "medium", "--confidence", "low", "--options", "Yes | No"], as("planner"))).out,
      /the approver sent #2 up with its own options, and says what each does to the task: leave --options out/
    );
    const weigh = await a6g(["council", "open", "2", "--stakes", "medium", "--confidence", "low"], as("planner"));
    assert.equal(weigh.code, 0, weigh.out);
    assert.match(
      weigh.out,
      /It's guarded \(the approval rules: size L is over this team's M \(team\.json approval\), so only a choice that doesn't build it can be settled here\): if every seat ranks the same option first, none unsure, and each finds its choice moves nothing the operator guards/
    );
    const sat = (await task("2")).council;
    assert.deepEqual(
      [sat?.settles, sat?.topic, sat?.sent, sat?.headline, sat?.options.map((o) => o.text)],
      [true, "product", held.sentUp?.at, "Reward customers who come back?", ["Yes, points per order", "Not until checkout is done"]]
    );
    assert.equal(sat?.reason, "Size L is over what I approve.\nThe approver recommends: (b) checkout comes first");
    // Which choice builds it is the approver's word, and what each option does to the task goes with the council.
    assert.deepEqual([sat?.theirBuild, sat?.builds, sat?.drops], ["a", "a", "b"]);
    // The task doesn't move until the council has closed.
    assert.match(
      (await a6g(["task", "status", "2", "proposed", "--reason", "taking it back"], as("planner"))).out,
      /the approver sent #2 up, and it's weighed before it moves: a6g council open 2/
    );
    // While it sits the approver can't send it up again, and the operator's inbox has nothing of it.
    assert.match((await a6g(ESCALATE("2"), as("approver"))).out, /council c1 is weighing #2 now, and its close settles it or raises it to the operator/);
    assert.equal(unweighed([await task("2")]).length, 0);
    // Every seat ranks "not yet" first, and each says that choice moves nothing the operator guards: settled.
    const NOT_BUILT = ["--keeps", "nothing is built yet, so nothing changes for anyone"];
    for (const seat of ["user", "operator", "skeptic"]) await a6g(PASS("2", seat), as("councillor"));
    const brief = await a6g(["council", "brief", "2", "--seat", "operator"], as("councillor"));
    assert.match(
      brief.out,
      /This question is guarded: the approval rules: size L is over this team's M \(team\.json approval\), so only a choice that doesn't build it can be settled here\./
    );
    for (const seat of ["user", "operator", "skeptic"])
      assert.equal((await a6g([...OPINION(seat, "2", "9", "high", "2"), ...NOT_BUILT], as("councillor"))).code, 0);
    const settled = await a6g(["council", "close", "2", "--recommend", "checkout comes first", "--undo", "bring the proposal back"], as("planner"));
    assert.equal(settled.code, 0, settled.out);
    assert.match(settled.out, /^Settled by the council: \(b\) Not until checkout is done\./);
    assert.match(
      settled.out,
      /The approver sent #2 up, and \(b\) means it isn't built: reject it, naming the decision \(a6g task status 2 rejected --reason "d1: …"\)\./
    );
    const after = await task("2");
    assert.deepEqual([after.status, after.sentUp ?? null, after.ask ?? null, after.council?.outcome?.result], ["researching", null, null, "settled"]);
    // Settled, the task is the planner's to move again, as decided.
    assert.equal((await a6g(["task", "status", "2", "rejected", "--reason", "d1: checkout comes first"], as("planner"))).code, 0);
    const [made] = await store().decisions.all();
    assert.deepEqual([made?.id, made?.route, made?.tasks], ["d1", "tell", ["2"]]);
    assert.match(
      made?.rule ?? "",
      /^the approval rules: size L is over this team's M \(team\.json approval\), so only a choice that doesn't build it can be settled here, and every seat found the choice moves none of it: every seat that sat \(3 of 3\) ranked \(b\) first/
    );
  });

  test("what the approver sent up reaches the operator when the seats agree and don't all find the choice moves nothing, with what each option does", async () => {
    const { as, task, store } = setup();
    await propose2(as, "1", "A loyalty scheme");
    const sendUp = [
      ...ESCALATE("1").slice(0, ESCALATE("1").indexOf("--builds")),
      "--builds",
      "a",
      "--drops",
      "b",
      ...ESCALATE("1").slice(ESCALATE("1").indexOf("--recommend")),
    ];
    assert.equal((await a6g([...sendUp, "--principle", "Nothing new is built until checkout is done"], as("approver"))).code, 0);
    assert.equal((await a6g(["council", "open", "1", "--stakes", "medium", "--confidence", "low"], as("planner"))).code, 0);
    assert.deepEqual([(await task()).council?.theirBuild, (await task()).council?.principle], ["a", "Nothing new is built until checkout is done"]);
    // The seats agree on building it: that's work only the operator approves, whatever they say it keeps.
    for (const seat of ["operator", "business", "skeptic"]) await a6g(PASS("1", seat), as("councillor"));
    for (const seat of ["operator", "business", "skeptic"])
      assert.equal((await a6g([...OPINION(seat, "9", "2"), "--keeps", "it changes nothing they guard"], as("councillor"))).code, 0);
    const raised = await a6g(["council", "close", "1", "--recommend", "repeat buyers are the brief's first aim"], as("planner"));
    assert.equal(raised.code, 0, raised.out);
    assert.match(
      raised.out,
      /^Raised to the operator: Reward customers who come back\?\nThe council agreed, and it's theirs all the same \(\(a\) builds work only the operator approves\): every seat that sat/
    );
    const asked = await task();
    assert.deepEqual(
      [asked.status, asked.sentUp ?? null, asked.ask?.by, asked.ask?.builds, asked.ask?.drops, asked.ask?.council, asked.ask?.principle],
      ["question", null, "approver", "a", "b", "c1", "Nothing new is built until checkout is done"]
    );
    assert.match(
      asked.ask?.rule ?? "",
      /^the approval rules: size L is over this team's M \(team\.json approval\), so only a choice that doesn't build it can be settled here; the council agreed \(.*\), but \(a\) builds work only the operator approves$/
    );
    assert.equal((await store().decisions.all()).length, 0);
    // Their yes still approves it there and then, as the approver marked it; and it confirms the principle with it.
    const yes = await a6g(["task", "answer", "1", "--recommended", "--principle"], as(null));
    assert.equal(yes.code, 0, yes.out);
    assert.match(yes.out, /Approved, as your answer takes the option that builds it as written/);
    assert.match(yes.out, /\nConfirmed as principle p1: Nothing new is built until checkout is done\n/);
    assert.deepEqual([(await task()).status, (await task()).approval?.by], ["approved", "operator"]);
  });

  test("a change of scope the council agrees on is settled, and is a dated team decision in the task graph with the work that came after it", async () => {
    const { as, task, store } = setup();
    await a6g(["task", "add", "Sell in a third market"], as("planner"));
    // The default agreement: a change of scope is always asked, whatever it would cost, and left to the council.
    assert.match(
      (await a6g(["decision", "agreement"], as("planner"))).out,
      /Left to the council, which settles it when every seat agrees \(asked when it doesn't\): scope\./
    );
    const open = await a6g(OPEN("1", "scope", "low", "high"), as("planner"));
    assert.equal(open.code, 0, open.out);
    assert.match(open.out, /If every seat ranks the same option first, none unsure, it's settled and recorded for the operator to review/);
    await seatsVote(as, "1", ["operator", "business", "skeptic"]);
    const closed = await a6g(["council", "close", "1", "--recommend", "it's what the brief asks for"], as("planner"));
    assert.match(closed.out, /^Settled by the council: \(a\) Only the customer\./);
    assert.match(
      closed.out,
      /It's a team decision in the task graph, dated, before #1\. Work it adds or changes carries it, .*: a6g task add "…" --decision d1, a6g task edit <id> --decision d1\./
    );
    const [made] = await store().decisions.all();
    assert.deepEqual([made?.id, made?.topic, made?.route, made?.tasks], ["d1", "scope", "tell", ["1"]]);
    assert.match(made?.rule ?? "", /^the agreement asks, and the council settled it: every seat that sat \(3 of 3\) ranked \(a\) first/);
    assert.deepEqual([(await task()).status, (await task()).council?.outcome?.result], ["proposed", "settled"]);

    // Work that follows from it carries it, which only the planner says, and of a decision there is.
    const followed = await a6g(["task", "add", "Translate the checkout", "--decision", "d1"], as("planner"));
    assert.match(followed.out, /^task 2 added \(proposed, following decision d1\): Translate the checkout/);
    assert.equal((await task("2")).decision, "d1");
    assert.match((await task("2")).history[0]?.what ?? "", /^added as proposed, following decision d1$/);
    await a6g(["task", "add", "Prices in a second currency"], as("planner"));
    assert.match((await a6g(["task", "edit", "3", "--decision", "#d1"], as("planner"))).out, /^task 3: edited decision\n$/);
    assert.match((await a6g(["task", "add", "Other", "--decision", "d9"], as("planner"))).out, /--decision: no decision d9/);
    assert.match((await a6g(["task", "edit", "3", "--decision", "d9"], as("planner"))).out, /--decision: no decision d9/);
    const finding = ["task", "add", "The cart crashes", "--kind", "bug", "--sev", "minor", "--body", "Pay with an empty cart, and the page crashes."];
    assert.match(
      (await a6g([...finding, "--decision", "d1"], as("builder"))).out,
      /saying which decision work follows from is the planner's; you're the builder/
    );
    assert.match((await a6g(["task", "show", "2"], as("planner"))).out, /follows from the team's decision d1 \(a6g decision show d1\)/);
    assert.match((await a6g(["decision", "show", "d1"], as("planner"))).out, /\ndecided on: #1\nled to: #2, #3\n/);

    // In the graph it's a card of its own, with its date, before the task it was decided on and what followed.
    const doc = levelDiagram(await store().tasks.all(), { title: "Shop", decisions: await store().decisions.all() }) as {
      nodes: Record<string, unknown>[];
      edges: { source: string; target: string; label: string }[];
    };
    const card = doc.nodes.find((n) => n["id"] === "d1");
    assert.deepEqual(
      [card?.["kind"], card?.["date"], card?.["parentId"], card?.["label"]],
      ["team-decision", made?.at.slice(0, 10), NO_JOURNEY, "Who sees a customer's past orders?"]
    );
    // What was decided, who and on what, the tasks it was about and led to; tagged while it's for the operator to review.
    assert.match(String(card?.["description"]), /^→ Only the customer\n\d{1,2} \w{3} \d{4} · council of 3 · scope\nabout #1 · led to #2, #3$/);
    assert.equal(card?.["team"], "To review");
    // Dashed to the task it was about, solid to the work that followed.
    assert.deepEqual(
      doc.edges.filter((e) => e.source === "d1").map((e) => `${e.target} ${(e as { style?: string }).style}`),
      ["t1 dashed", "t2 solid", "t3 solid"]
    );
    // The link comes off as it went on.
    assert.equal((await a6g(["task", "edit", "3", "--decision", "none"], as("planner"))).code, 0);
    assert.equal((await task("3")).decision, null);
  });

  test("a seat says what it reasons from; one that says it's the operator's sends an agreed council up, with what nobody could check", async () => {
    const { as, store, task } = setup();
    await a6g(["task", "add", "Order history"], as("planner"));
    await handsOn(store());
    assert.equal((await a6g(OPEN("1", "product", "medium", "low"), as("planner"))).code, 0);
    // The skeptic's turn is where a missing option is looked for: none needs a reason.
    assert.match(
      (await a6g(["council", "propose", "1", "--seat", "skeptic", "--none"], as("councillor"))).out,
      /the skeptic's turn at the options is where a missing one is found: add it .* or say in a line why there is none: --none --why/
    );
    for (const seat of ["user", "operator", "skeptic"]) assert.equal((await a6g(PASS("1", seat), as("councillor"))).code, 0);
    assert.equal((await task()).council?.proposals.find((p) => p.seat === "skeptic")?.why, NOTHING);
    // An opinion without its ground is refused, and says what a ground is.
    const bare = OPINION("user", "9", "2").filter((arg, i, all) => arg !== "--from" && all[i - 1] !== "--from");
    assert.match((await a6g(bare, as("councillor"))).out, /say what you reason from, before any option: --from/);
    await a6g(OPINION("user", "9", "2"), as("councillor"));
    const sent = await a6g([...OPINION("operator", "8", "3"), "--theirs", "It reverses what the brief says about who sees orders."], as("councillor"));
    assert.equal(sent.code, 0, sent.out);
    await a6g([...OPINION("skeptic", "9", "3"), "--unknown", "whether support reads orders every day"], as("councillor"));
    const whole = (await a6g(["council", "show", "1"], as("planner"))).out;
    assert.match(whole, /\): ready\n/);
    assert.match(whole, /\n {4}reasons from: The direction puts customers' trust first; orders are kept by customer\./);
    assert.match(whole, /\n {4}says it's the operator's to decide: It reverses what the brief says about who sees orders\./);
    const closed = await a6g(["council", "close", "1", "--recommend", "customers expect it", "--undo", "revert it"], as("planner"));
    assert.match(
      closed.out,
      /^Raised to the operator: .*\nThe council agreed, and it's theirs all the same: every seat that sat \(3 of 3\) ranked \(a\) first, and none was unsure of it; the operator seat asked that the operator decide \(It reverses what the brief says about who sees orders\.\)\./
    );
    assert.match(
      closed.out,
      /\nWhat the seats couldn't check:\n {2}skeptic: whether support reads orders every day\nFind out what the team can\. What only the operator knows or holds, raise with them as a block/
    );
    const asked = await task();
    assert.deepEqual([asked.status, asked.council?.outcome?.verdict, asked.council?.outcome?.result], ["question", "clear", "asked"]);
    assert.match(asked.ask?.rule ?? "", /the operator seat asked that the operator decide/);
    assert.equal((await store().decisions.all()).length, 0);
    assert.match(
      (await a6g(["task", "history", "1"], as("planner"))).out + (await a6g(["task", "show", "1"], as("planner"))).out,
      /council: the operator seat gave its opinion, and said it's the operator's to decide/
    );
    // The council's own numbers: held, settled, left with the operator, and how many of those a seat sent up.
    const since = new Date(Date.now() - 86_400_000).toISOString();
    assert.deepEqual(checkIns(await store().decisions.all(), await store().tasks.all(), await store().controls.all(), since).council, {
      held: 1,
      settled: 0,
      asked: 1,
      sentUp: 1,
      overturned: 0,
    });
  });

  test("the operator overturns what a council settled: it only advises on that topic until they set the agreement again", async () => {
    const { as, store, task } = setup();
    const scope = async (id: string, title: string): Promise<string> => {
      await a6g(["task", "add", title], as("planner"));
      const open = await a6g(OPEN(id, "scope", "low", "high"), as("planner"));
      assert.equal(open.code, 0, open.out);
      return open.out;
    };
    assert.match(await scope("1", "Sell in a third market"), /If every seat ranks the same option first, none unsure, it's settled/);
    await seatsVote(as, "1", ["operator", "business", "skeptic"]);
    assert.match((await a6g(["council", "close", "1", "--recommend", "it's what the brief asks for"], as("planner"))).out, /^Settled by the council/);
    assert.equal(councilOverturned(await store().decisions.all(), await store().controls.all(), "scope"), null);
    // Overturned: the next council on scope advises, and says why; one on another topic is as it was.
    assert.equal((await a6g(["decision", "review", "d1", "overturn", "--note", "Two markets are enough for now."], as(null))).code, 0);
    assert.equal(councilOverturned(await store().decisions.all(), await store().controls.all(), "scope"), "d1");
    assert.equal(councilOverturned(await store().decisions.all(), await store().controls.all(), "product"), null);
    assert.match(
      await scope("2", "Sell gift cards"),
      /It advises \(the operator overturned d1, which a council had settled on scope: the council advises on scope, and they decide, until they set it again in their agreement\)/
    );
    await seatsVote(as, "2", ["operator", "business", "skeptic"]);
    assert.match(
      (await a6g(["council", "close", "2", "--recommend", "x"], as("planner"))).out,
      /^Raised to the operator: .*\nThe council agreed, and it's theirs all the same/
    );
    assert.equal((await task("2")).status, "question");
    // Its numbers say so too.
    const since = new Date(Date.now() - 86_400_000).toISOString();
    assert.deepEqual(checkIns(await store().decisions.all(), await store().tasks.all(), await store().controls.all(), since).council, {
      held: 2,
      settled: 1,
      asked: 1,
      sentUp: 0,
      overturned: 1,
    });
    assert.match(
      agreementContext(await store().controls.all(), await store().decisions.all(), { technical: true, council: true }),
      /The council only advises on scope: the operator overturned d1, which it had settled\./
    );
    // The agreement set again: the council starts afresh on the topic.
    await new Promise((done) => setTimeout(done, 5));
    await store().controls.create(agreementControl("fixture", OPERATOR, DEFAULT_AGREEMENT));
    assert.equal(councilOverturned(await store().decisions.all(), await store().controls.all(), "scope"), null);
    assert.match(await scope("3", "Sell abroad"), /If every seat ranks the same option first, none unsure, it's settled/);
  });

  test("a councillor reads the task graph and files nothing in it", async () => {
    const { as, store } = setup();
    await a6g(["task", "add", "Order history"], as("planner"));
    assert.equal((await a6g(["task", "show", "1"], as("councillor"))).code, 0);
    assert.equal((await a6g(["task", "list"], as("councillor"))).code, 0);
    const finding = ["task", "add", "Orders leak", "--kind", "bug", "--sev", "major", "--body", "Anyone signed in can read another customer's orders."];
    for (const command of [finding, ["task", "note", "1", "The risk seat thinks this leaks."], ["task", "claim", "1"]]) {
      const refused = await a6g(command, as("councillor"));
      assert.equal(refused.code, 2, command.join(" "));
      assert.match(
        refused.out,
        /a councillor reads tasks \(a6g task show <id>, a6g task list\) and files nothing: what you found goes in your seat's reasoning/
      );
    }
    assert.equal((await store().tasks.all()).length, 1);
    assert.equal((await store().tasks.get("1"))?.notes.length, 0);
  });

  test("what isn't a judgment has no council; a wait that nothing ends says to run it again", async () => {
    const { as } = setup();
    await a6g(["task", "add", "The design", "--kind", "design"], as(null));
    await a6g(["task", "add", "Checkout", "--kind", "journey"], as("planner"));
    await a6g(["task", "add", "Payments"], as("planner"));
    await a6g(
      [
        "task",
        "status",
        "3",
        "blocked",
        "--headline",
        "Add the payment key so customers can pay?",
        "--recommend",
        "add it to the vault",
        "--reason",
        "only you hold it",
      ],
      as("planner")
    );
    assert.match((await a6g(OPEN("1", "product", "high", "low"), as("planner"))).out, /#1 is the design check-in, which the operator agrees themselves/);
    assert.match((await a6g(OPEN("2", "product", "high", "low"), as("planner"))).out, /#2 is a journey, which only groups tasks/);
    assert.match(
      (await a6g(OPEN("3", "product", "high", "low"), as("planner"))).out,
      /#3 is blocked on something only the operator holds .*: a council weighs judgments/
    );
    assert.match((await a6g(["council", "show", "3"], as("planner"))).out, /no council has sat on #3/);
    await a6g(["task", "add", "Order history"], as("planner"));
    await a6g(OPEN("4", "product", "high", "low"), as("planner"));
    await a6g(PASS("4", "user"), as("councillor"));
    const waited = await a6g(["council", "wait", "4", "--seat", "user"], {
      ...as("councillor"),
      env: { ...as("councillor").env, A6G_COUNCIL_WAIT_MS: "300", A6G_COUNCIL_POLL_MS: "50" },
    });
    assert.match(waited.out, /^Still proposing\. Run it again: a6g council wait 4 --seat user\n$/);
    assert.match(
      (await a6g(["council", "opinion", "4", "--seat", "user", "--z", "1"], as("councillor"))).out,
      /a6g council opinion takes --seat, --a, --b, --c, --d, --e, --confidence, --why, --from, --theirs, --unknown, --keeps, --follows, not --z/
    );
    assert.match((await a6g(["council"], as("planner"))).out, /^usage: a6g council <command>/);
  });
});

// A scored proposal of size L, which the approver sends up to the operator.
const SCORE = "--pain 2 --reach 2 --revenue 2 --wow 1 --distribution 1 --leverage 1 --urgency 1 --risk 0 --confidence hunch --size L".split(" ");
const propose2 = async (as: ReturnType<typeof setup>["as"], id: string, title: string): Promise<void> => {
  await a6g(["task", "add", title, "--kind", "feature"], as("planner"));
  const scored = await a6g(
    [
      "task",
      "score",
      id,
      ...SCORE,
      "--why",
      "repeat buyers",
      "--asked",
      "the operator",
      "--simplify",
      "a code",
      "--simplest",
      "points",
      "--headline",
      "Reward customers who come back?",
    ],
    as("planner")
  );
  assert.equal(scored.code, 0, scored.out);
};
const ESCALATE = (id: string): string[] => [
  "task",
  "escalate",
  id,
  "--headline",
  "Reward customers who come back?",
  "--options",
  "Yes, points per order | Not until checkout is done",
  "--builds",
  "none",
  "--recommend",
  "(b) checkout comes first",
  "--reason",
  "Size L is over what I approve.",
  "--topic",
  "scope",
];
const seatsVote = async (as: ReturnType<typeof setup>["as"], id: string, seats: string[], a = "9", b = "2"): Promise<void> => {
  for (const seat of seats) await a6g(PASS(id, seat), as("councillor"));
  for (const seat of seats) assert.equal((await a6g(OPINION(seat, a, b, "high", id), as("councillor"))).code, 0);
};

describe("a change of scope the approver would send up", () => {
  // A proposal small enough for the approver to approve: only its own judgment makes it the operator's.
  const small = async (as: ReturnType<typeof setup>["as"], id: string, title: string): Promise<void> => {
    await a6g(["task", "add", title, "--kind", "feature"], as("planner"));
    const score = [...SCORE.slice(0, -1), "S", "--why", "repeat buyers", "--asked", "the operator", "--simplify", "a code", "--simplest", "points"];
    assert.equal((await a6g(["task", "score", id, ...score, "--headline", "Reward customers who come back?"], as("planner"))).code, 0);
  };

  test("goes to the council first: sent back for it, settled there, and not sent up for scope again", async () => {
    const { as, store, task } = setup();
    await small(as, "1", "A loyalty scheme");
    const up = await a6g(ESCALATE("1"), as("approver"));
    assert.equal(up.code, 2);
    assert.match(
      up.out,
      /on this team a change of scope goes to the council before the operator \(the working agreement leaves scope to it\): send #1 back for it: a6g task research 1 --note "scope: /
    );
    assert.equal((await task()).status, "proposed", "nothing reached the operator");
    assert.equal(
      (await a6g(["task", "research", "1", "--note", "scope: a loyalty scheme is beyond the brief: build it now, or not yet"], as("approver"))).code,
      0
    );
    // The planner puts it to the council, which may settle it: it never reached the operator.
    const open = await a6g(OPEN("1", "scope", "medium", "low"), as("planner"));
    assert.equal(open.code, 0, open.out);
    assert.equal((await task()).council?.settles, true);
    await seatsVote(as, "1", ["operator", "business", "skeptic"]);
    const closed = await a6g(["council", "close", "1", "--recommend", "it's what the brief asks for", "--undo", "drop the task"], as("planner"));
    assert.match(closed.out, /^Settled by the council: /);
    assert.deepEqual(
      (await store().decisions.all()).map((d) => [d.id, d.topic, d.tasks]),
      [["d1", "scope", ["1"]]]
    );
    // Back with the approver, the scope is settled: it judges the rest, and approves what's within its limits.
    assert.equal((await a6g(["task", "status", "1", "proposed", "--reason", "decision d1 settled its scope"], as("planner"))).code, 0);
    assert.match(
      (await a6g(ESCALATE("1"), as("approver"))).out,
      /the team's decision d1 settled #1's change of scope \(a6g decision show d1\), and the operator reviews it there: judge the rest as any proposal/
    );
    assert.equal(
      (await a6g(["task", "approve", "1", "--note", "the council settled its scope (d1); small, and it follows the direction"], as("approver"))).code,
      0
    );
    assert.equal((await task()).status, "approved");
    // Work the decision adds is covered by it too.
    await small(as, "2", "Points on the order confirmation");
    assert.equal((await a6g(["task", "edit", "2", "--decision", "d1"], as("planner"))).code, 0);
    assert.match((await a6g(ESCALATE("2"), as("approver"))).out, /the team's decision d1 settled #2's change of scope/);
  });

  test("is sent up when an approval rule keeps it from the approver, the operator keeps scope theirs, or it's about something else: to the council first", async () => {
    const { as, store, task } = setup();
    const OWN = "the approver's own call: a change of scope, or something it judged the operator's";
    // Over the approver's size: the team's approval rules make it the operator's to approve, whatever it's about.
    await propose2(as, "1", "A loyalty scheme");
    assert.equal((await a6g(ESCALATE("1"), as("approver"))).code, 0);
    assert.deepEqual([(await task()).status, (await task()).ask ?? null], ["researching", null], "held for the council, not with the operator");
    assert.match((await task()).sentUp?.rule ?? "", /^the approval rules: size L is over this team's M /);
    // Which choice builds it is the approver's word. It marked none, so the council can't tell, and only advises.
    assert.match(
      (await a6g(["council", "open", "1", "--stakes", "medium", "--confidence", "low"], as("planner"))).out,
      /It advises \(the approval rules: size L is over this team's M \(team\.json approval\), and the approver named no option as the proposal as written, so the council can't tell which choice builds it: the council advises, and they decide\)/
    );
    await seatsVote(as, "1", ["operator", "business", "skeptic"], "2", "9");
    assert.match(
      (await a6g(["council", "close", "1", "--recommend", "checkout comes first"], as("planner"))).out,
      /^Raised to the operator: .*\nThe council agreed, and it's theirs all the same: every seat/
    );
    assert.deepEqual([(await task()).status, (await task()).ask?.by, (await task()).ask?.builds], ["question", "approver", undefined]);
    // Another topic, on the approver's own call: privacy is guarded, so the council may settle what moves nothing.
    await small(as, "2", "Gift cards");
    const privacy = [...ESCALATE("2").slice(0, -1), "privacy"];
    assert.equal((await a6g(privacy, as("approver"))).code, 0);
    assert.deepEqual([(await task("2")).status, (await task("2")).sentUp?.rule], ["researching", OWN]);
    const guarded = await a6g(["council", "open", "2", "--stakes", "medium", "--confidence", "low"], as("planner"));
    assert.equal(guarded.code, 0, guarded.out);
    assert.match(guarded.out, /It's guarded \(privacy is the operator's wherever a choice moves what they guard \(Article 3\)\)/);
    assert.deepEqual([(await task("2")).council?.topic, (await task("2")).council?.theirBuild], ["privacy", undefined]);
    // Every seat agrees, and two say what their choice keeps: one without, and it reaches the operator.
    const seats = ["risk", "user", "operator"];
    for (const seat of seats) await a6g(PASS("2", seat), as("councillor"));
    for (const seat of seats)
      await a6g(
        [...OPINION(seat, "2", "9", "high", "2"), ...(seat === "operator" ? [] : ["--keeps", "nothing is built, so nothing is collected"])],
        as("councillor")
      );
    const up = await a6g(["council", "close", "2", "--recommend", "checkout comes first"], as("planner"));
    assert.match(
      up.out,
      /^Raised to the operator: .*\nThe council agreed, and it's theirs all the same \(the operator seat didn't find that \(b\) keeps what the operator guards as it is, or follows a principle of theirs\)/
    );
    assert.deepEqual([(await task("2")).status, (await task("2")).ask?.by, (await task("2")).sentUp ?? null], ["question", "approver", null]);
    // A topic the agreement would leave to the planner, had the question been its own: what the approver sent up is
    // weighed all the same, under the approver's topic, and the planner can't take it back before it is.
    await small(as, "3", "A gift message");
    assert.match(
      (await a6g(ESCALATE("3").slice(0, -2), as("approver"))).out,
      /say what it's about: --topic product\|scope\|design\|technical\|cost\|security\|privacy\|rules\. On this team what you send up goes to the council first/
    );
    assert.equal((await a6g([...ESCALATE("3").slice(0, -1), "product"], as("approver"))).code, 0);
    for (const to of ["proposed", "rejected"])
      assert.match(
        (await a6g(["task", "status", "3", to, "--reason", "a line on the receipt is enough"], as("planner"))).out,
        /the approver sent #3 up, and it's weighed before it moves/
      );
    assert.match(
      (await a6g(["council", "open", "3", "--topic", "design", "--stakes", "medium", "--confidence", "low"], as("planner"))).out,
      /the approver sent #3 up as a product question, and the council sits on it as that: leave --topic out/
    );
    const weighed3 = await a6g(["council", "open", "3", "--stakes", "medium", "--confidence", "low"], as("planner"));
    assert.equal(weighed3.code, 0, weighed3.out);
    assert.match(weighed3.out, /If every seat ranks the same option first, none unsure, it's settled and recorded for the operator to review/);
    assert.deepEqual([(await task("3")).council?.guarded, (await task("3")).council?.rule], [undefined, OWN]);
    await seatsVote(as, "3", ["user", "operator", "skeptic"], "2", "9");
    const settled3 = await a6g(["council", "close", "3", "--recommend", "checkout comes first", "--undo", "bring it back"], as("planner"));
    assert.match(settled3.out, /^Settled by the council: \(b\) Not until checkout is done\./);
    assert.match(settled3.out, /The approver sent #3 up\. Act on it as decided: reshape it and bring it back for the approver/);
    assert.equal((await task("3")).sentUp ?? null, null);
    assert.equal((await a6g(["task", "status", "3", "proposed", "--reason", "d1: after checkout, as a smaller step"], as("planner"))).code, 0);
    // The operator keeps changes of scope theirs: sent up on the approver's call, and the council only advises.
    await store().controls.create(agreementControl("fixture", OPERATOR, SCOPE_THEIRS));
    await small(as, "4", "A referral code");
    assert.equal((await a6g(ESCALATE("4"), as("approver"))).code, 0);
    assert.equal((await task("4")).sentUp?.rule, OWN);
    assert.match(
      (await a6g(["council", "open", "4", "--stakes", "medium", "--confidence", "low"], as("planner"))).out,
      /It advises \(the agreement always asks about scope: the council advises, and they decide\)/
    );
    // A task that has had its two councils gets no third: what's sent up then goes straight to the operator.
    await small(as, "5", "A wish list");
    await update(store().tasks, "5", (t) => ({ ...t, council: { ...standDown(opened(), "the question changed", "planner"), n: 2, id: "c2" } }));
    assert.equal((await a6g(ESCALATE("5"), as("approver"))).code, 0);
    assert.deepEqual([(await task("5")).status, (await task("5")).ask?.by, (await task("5")).sentUp ?? null], ["question", "approver", null]);
    // And a team with no council sends it up as it always did: straight to the operator.
    const plain = setup(baseTeam({ board: "tasks", roles: { planner: {}, builder: {}, reviewer: {}, approver: {} } }));
    await small(plain.as, "1", "A loyalty scheme");
    assert.equal((await a6g(ESCALATE("1"), plain.as("approver"))).code, 0);
    assert.deepEqual([(await plain.task()).status, (await plain.task()).ask?.by, (await plain.task()).sentUp ?? null], ["question", "approver", null]);
  });
});

describe("a council never acts over the operator", () => {
  test("only a question that hasn't reached them can be settled: one in their inbox is advised on, whoever raised it last", async () => {
    const { as, store, task } = setup();
    await propose2(as, "1", "A loyalty scheme");
    // The operator raises it to themselves: it's in their inbox, whoever puts it there.
    assert.equal((await a6g(ESCALATE("1"), as(null))).code, 0);
    assert.equal((await task()).status, "question");
    // The planner raises it again in its own name: it's with the operator all the same.
    const again = await a6g(
      [
        "task",
        "ask",
        "1",
        "--headline",
        "Reward customers who come back?",
        "--options",
        "Yes, points per order | Not until checkout is done",
        "--builds",
        "none",
        "--recommend",
        "(b) checkout comes first",
        "--reason",
        "Size L.",
      ],
      as("planner")
    );
    assert.equal(again.code, 0, again.out);
    assert.equal((await task()).ask?.by, "planner");
    const open = await a6g(["council", "open", "1", "--topic", "product", "--stakes", "medium", "--confidence", "low"], as("planner"));
    assert.equal(open.code, 0, open.out);
    assert.match(open.out, /It advises \(.*: the council advises, and they decide\)/);
    assert.equal((await task()).council?.settles, false);
    await seatsVote(as, "1", ["user", "operator", "skeptic"]);
    const closed = await a6g(["council", "close", "1", "--recommend", "repeat buyers are the brief's first aim"], as("planner"));
    assert.match(
      closed.out,
      /^With the operator, now with the council's ranking: Reward customers who come back\?\nThe council agreed, and it's theirs all the same/
    );
    assert.deepEqual([(await task()).status, (await task()).council?.outcome?.result, (await store().decisions.all()).length], ["question", "asked", 0]);
    // As it stands it waits for them: no second council over it, and nothing replaces what it asked.
    assert.match(
      (await a6g(["council", "open", "1", "--topic", "product", "--stakes", "high", "--confidence", "low"], as("planner"))).out,
      /council c1 weighed #1, and it's with the operator as it stands: it waits for their answer/
    );
    assert.match(
      (await a6g(["task", "status", "1", "blocked", "--headline", "Wait a year?", "--recommend", "(b) wait", "--reason", "x"], as("planner"))).out,
      /#1 is asked as council c1 weighed it/
    );
    assert.equal(unweighed([await task()]).length, 0);
  });

  test("what a question's options do to the task goes with it only while the council weighs those options", async () => {
    const { as, task } = setup();
    const marked = (id: string): string[] => {
      const up = ESCALATE(id);
      return [...up.slice(0, up.indexOf("--builds")), "--builds", "a", "--drops", "b", ...up.slice(up.indexOf("--recommend"))];
    };
    // The operator raised it, saying which option builds it. The planner puts the same choice in another order: a
    // letter would now name the other option, so the marks don't go with the council's question.
    await propose2(as, "1", "A loyalty scheme");
    assert.equal((await a6g(marked("1"), as(null))).code, 0);
    assert.deepEqual([(await task()).ask?.builds, (await task()).ask?.drops], ["a", "b"]);
    const other = ["council", "open", "1", "--topic", "product", "--stakes", "medium", "--confidence", "low"];
    assert.equal((await a6g([...other, "--options", "Not until checkout is done | Yes, points per order"], as("planner"))).code, 0);
    assert.deepEqual([(await task()).council?.builds, (await task()).council?.drops], [undefined, undefined]);
    await seatsVote(as, "1", ["user", "operator", "skeptic"]);
    assert.equal((await a6g(["council", "close", "1", "--recommend", "checkout comes first"], as("planner"))).code, 0);
    const reordered = (await task()).ask;
    assert.deepEqual([reordered?.options?.[0], reordered?.builds, reordered?.drops], ["Not until checkout is done", undefined, undefined]);
    // Their answer takes (a), which is "not yet" now: it approves nothing by itself.
    assert.match((await a6g(["task", "answer", "1", "--recommended"], as(null))).out, /The planner hears within a minute and moves it on\./);
    assert.equal((await task()).status, "question");
    // Weighed as it was asked, an option keeps its letter, and their yes still approves the work there and then.
    await propose2(as, "2", "Gift cards");
    assert.equal((await a6g(marked("2"), as(null))).code, 0);
    assert.equal((await a6g(["council", "open", "2", "--topic", "product", "--stakes", "medium", "--confidence", "low"], as("planner"))).code, 0);
    assert.deepEqual([(await task("2")).council?.builds, (await task("2")).council?.drops], ["a", "b"]);
    await seatsVote(as, "2", ["user", "operator", "skeptic"]);
    assert.equal((await a6g(["council", "close", "2", "--recommend", "repeat buyers are the brief's first aim"], as("planner"))).code, 0);
    assert.deepEqual([(await task("2")).ask?.builds, (await task("2")).ask?.drops], ["a", "b"]);
    assert.match(
      (await a6g(["task", "answer", "2", "--recommended"], as(null))).out,
      /Approved, as your answer takes the option that builds it as written/
    );
  });

  test("what the approver sends up as an open question gets its options from the planner, and still goes to the council first", async () => {
    const { as, task } = setup();
    await a6g(["task", "add", "A loyalty scheme", "--kind", "feature"], as("planner"));
    const score = [...SCORE.slice(0, -1), "S", "--why", "repeat buyers", "--asked", "the operator", "--simplify", "a code", "--simplest", "points"];
    await a6g(["task", "score", "1", ...score, "--headline", "Reward customers who come back?"], as("planner"));
    const open = [
      "task",
      "escalate",
      "1",
      "--headline",
      "What should a returning customer get?",
      "--recommend",
      "points per order",
      "--reason",
      "It's a choice of theirs.",
      "--topic",
      "product",
    ];
    assert.equal((await a6g(open, as("approver"))).code, 0);
    assert.deepEqual([(await task()).status, (await task()).sentUp?.options ?? null], ["researching", null]);
    const bare = ["council", "open", "1", "--stakes", "high", "--confidence", "low"];
    assert.match((await a6g(bare, as("planner"))).out, /a council weighs options: give the 2 to 5 you see/);
    const weighed = await a6g([...bare, "--options", "Points per order | A discount on the next order"], as("planner"));
    assert.equal(weighed.code, 0, weighed.out);
    const sat = (await task()).council;
    assert.deepEqual([sat?.sent, sat?.builds ?? null, sat?.options.length], [(await task()).sentUp?.at, null, 2]);
    assert.equal(sat?.headline, "What should a returning customer get?");
  });

  test("the operator answers, approves or rejects while it sits: the council stands down, and nothing is decided or asked again", async () => {
    const { as, store, task } = setup();
    // An answer the planner has already acted on: the task has left their inbox by the time the seats agree.
    await propose2(as, "1", "A loyalty scheme");
    await a6g(ESCALATE("1"), as(null));
    await a6g(["council", "open", "1", "--topic", "scope", "--stakes", "medium", "--confidence", "low"], as("planner"));
    assert.equal((await a6g(["task", "answer", "1", "(b) not until checkout is done"], as(null))).code, 0);
    assert.equal((await a6g(["task", "status", "1", "proposed", "--reason", "the operator answered: after checkout"], as("planner"))).code, 0);
    await seatsVote(as, "1", ["operator", "business", "skeptic"]);
    const answered = await a6g(["council", "close", "1", "--recommend", "x", "--undo", "y"], as("planner"));
    assert.match(
      answered.out,
      /^Council c1 stood down, and nothing is decided or asked: the operator dealt with #1 while the council sat \(answered: \(b\) not until checkout is done\), and that stands\./
    );
    assert.deepEqual([(await task()).status, (await task()).council?.outcome?.result], ["proposed", "moot"]);

    // An approval of what the approver sent up, while its council sits: the close doesn't put approved work to them,
    // settles nothing over their word, and needn't wait for the seats.
    await propose2(as, "2", "Gift cards");
    await a6g(ESCALATE("2"), as("approver"));
    await a6g(["council", "open", "2", "--stakes", "medium", "--confidence", "low"], as("planner"));
    assert.equal((await a6g(["task", "approve", "2", "--note", "go ahead"], as(null))).code, 0);
    // What they note on it afterwards doesn't hide that they decided it.
    assert.equal((await a6g(["task", "note", "2", "Start with the smallest version."], as(null))).code, 0);
    const approved = await a6g(["council", "close", "2", "--recommend", "x"], as("planner"));
    assert.match(
      approved.out,
      /^Council c1 stood down, .*: the operator dealt with #2 while the council sat \(researching → approved: go ahead\), and that stands\./
    );
    assert.deepEqual([(await task("2")).status, (await task("2")).approval?.by, (await task("2")).sentUp ?? null], ["approved", "operator", null]);

    // A rejection: the council closes all the same, so the next question isn't held up behind it.
    await a6g(["task", "add", "Order history"], as("planner"));
    await a6g(OPEN("3", "product", "high", "low"), as("planner"));
    assert.equal((await a6g(["task", "reject", "3", "--reason", "not this year"], as(null))).code, 0);
    const rejected = await a6g(["council", "close", "3", "--recommend", "x"], as("planner"));
    assert.match(rejected.out, /^Council c1 stood down, and nothing is decided or asked: #3 is rejected now, and the question went with it\./);
    await a6g(["task", "add", "Refunds"], as("planner"));
    assert.equal((await a6g(OPEN("4", "product", "high", "low"), as("planner"))).code, 0, "the next council opens");
    assert.equal((await store().decisions.all()).length, 0);
  });

  test("someone else puts the task to them while the council sits: their question stands, and the council's isn't laid over it", async () => {
    const { as, store, task } = setup();
    await handsOn(store());
    await propose2(as, "1", "A loyalty scheme");
    assert.equal((await a6g(OPEN("1", "product", "medium", "low"), as("planner"))).code, 0);
    assert.equal((await task()).council?.settles, true);
    // The approver doesn't send up what a council is weighing: its close covers it.
    const meanwhile = await a6g(ESCALATE("1"), as("approver"));
    assert.equal(meanwhile.code, 2);
    assert.match(meanwhile.out, /council c1 is weighing #1 now, and its close settles it or raises it to the operator: add what you'd send up as a note/);
    assert.equal((await task()).status, "proposed");
    // The operator raises it themselves.
    assert.equal((await a6g(ESCALATE("1"), as(null))).code, 0);
    const theirs = (await task()).ask;
    await seatsVote(as, "1", ["user", "operator", "skeptic"]);
    const closed = await a6g(["council", "close", "1", "--recommend", "customers expect it", "--undo", "revert it"], as("planner"));
    assert.match(
      closed.out,
      /^Council c1 stood down, and nothing is decided or asked: #1 was raised to the operator by the operator while the council sat, and it stands as they asked it\./
    );
    assert.deepEqual([(await task()).ask, (await task()).council?.outcome?.result, (await store().decisions.all()).length], [theirs, "moot", 0]);
    // The escalation is still unweighed, and has one council left.
    assert.deepEqual(
      unweighed([await task()]).map((t) => t.id),
      ["1"]
    );
  });

  test("the agreement is read again at the close, and a second council settles nothing the first didn't", async () => {
    const { as, store, task } = setup();
    await handsOn(store());
    await a6g(["task", "add", "Order history"], as("planner"));
    await a6g(OPEN("1", "product", "medium", "low"), as("planner"));
    assert.equal((await task()).council?.settles, true);
    // While it sits, the operator says to always ask about the product.
    await store().controls.create(agreementControl("fixture", OPERATOR, { level: "hands-on", topics: { product: "ask" }, notes: "" }));
    await seatsVote(as, "1", ["user", "operator", "skeptic"]);
    const closed = await a6g(["council", "close", "1", "--recommend", "customers expect it", "--undo", "revert it"], as("planner"));
    assert.match(closed.out, /^Raised to the operator: .*\nThe council agreed, and it's theirs all the same/);
    const asked = await task();
    assert.deepEqual([asked.status, asked.council?.settles, (await store().decisions.all()).length], ["question", false, 0]);
    assert.match(asked.ask?.rule ?? "", /^the agreement always asks about product: the council advises, and they decide; the council agreed/);
    // Withdrawn and put again as something else: the first council didn't settle it, so the second only advises.
    await store().controls.create(agreementControl("fixture", OPERATOR, { level: "hands-on", topics: {}, notes: "" }));
    assert.equal((await a6g(["task", "status", "1", "proposed", "--reason", "the question changed"], as("planner"))).code, 0);
    const second = await a6g(OPEN("1", "design", "medium", "low"), as("planner"));
    assert.equal(second.code, 0, second.out);
    assert.match(second.out, /It advises \(an earlier council on this task \(c1\) didn't settle it: the council advises, and they decide\)/);
    const c2 = (await task()).council;
    assert.deepEqual([c2?.id, c2?.settles, c2?.earlier?.id, c2?.earlier?.result], ["c2", false, "c1", "asked"]);
    assert.match(
      (await a6g(["council", "show", "1"], as("planner"))).out,
      /An earlier council on this task \(c1\): with the operator: every seat that sat/
    );
  });

  test("two closes at once record one decision; a councillor reads the others only once its own scores are in", async () => {
    const { as, store, task } = setup();
    await handsOn(store());
    await a6g(["task", "add", "Order history"], as("planner"));
    await a6g(OPEN("1", "product", "medium", "low"), as("planner"));
    for (const seat of ["user", "operator", "skeptic"]) await a6g(PASS("1", seat), as("councillor"));
    await a6g(OPINION("user", "9", "2"), as("councillor"));
    // The skeptic hasn't scored: neither command shows it what the user seat gave.
    assert.match((await a6g(["council", "show", "1", "--seat", "skeptic"], as("councillor"))).out, /you read the other seats once your own scores are in/);
    assert.match((await a6g(["council", "show", "1"], as("councillor"))).out, /say which seat is yours/);
    const dump = JSON.parse((await a6g(["task", "show", "1", "--json"], as("councillor"))).out) as Task;
    assert.deepEqual([dump.council?.opinions, dump.council?.options.length], [[], 2]);
    assert.equal((JSON.parse((await a6g(["task", "show", "1", "--json"], as("planner"))).out) as Task).council?.opinions.length, 1);
    assert.match((await a6g(["council", "show", "1", "--seat", "user"], as("councillor"))).out, /^Council c1 on #1/);
    await a6g(OPINION("operator", "8", "3"), as("councillor"));
    await a6g(OPINION("skeptic", "7", "4"), as("councillor"));
    const CLOSE = ["council", "close", "1", "--recommend", "customers expect it", "--undo", "revert it"];
    const both = await Promise.all([a6g(CLOSE, as("planner")), a6g(CLOSE, as("planner"))]);
    assert.deepEqual(both.map((r) => r.code).sort(), [0, 2], both.map((r) => r.out).join("\n---\n"));
    assert.match(
      both.find((r) => r.code === 2)?.out ?? "",
      /council c1 is closed already|changed while it was being closed|is being closed by another command/
    );
    assert.deepEqual(
      (await store().decisions.all()).map((d) => d.id),
      ["d1"]
    );
    assert.equal((await task()).council?.outcome?.decision, "d1");
    // A close that marked its council settled and stopped before the record was written: finished by the next close,
    // once the first has had its moment (a second one at the same instant waits, so nothing is recorded twice).
    await a6g(["task", "add", "Refunds"], as("planner"));
    await a6g(OPEN("2", "product", "medium", "low"), as("planner"));
    await seatsVote(as, "2", ["user", "operator", "skeptic"]);
    const stopped = (at: string) =>
      update(store().tasks, "2", (t) => {
        const c = t.council as Council;
        return { ...t, council: closeCouncil(c, { recommendation: "customers expect it", by: "planner" }, Date.parse(at)) };
      });
    const sitting = (await task("2")).council as Council;
    await stopped(new Date().toISOString());
    assert.match(
      (await a6g(["council", "close", "2", "--recommend", "x", "--undo", "y"], as("planner"))).out,
      /council c1 is being closed by another command/
    );
    assert.equal((await store().decisions.all()).length, 1);
    await update(store().tasks, "2", (t) => ({ ...t, council: sitting }));
    await stopped(new Date(Date.now() - 60_000).toISOString());
    const finished = await a6g(["council", "close", "2", "--recommend", "x", "--undo", "revert it"], as("planner"));
    assert.match(finished.out, /^Settled by the council: \(a\) Only the customer\..*\nRecorded as d2, flagged for the operator/);
    assert.equal((await task("2")).council?.outcome?.decision, "d2");
    // On a team with a council, the way to raise a question is the council's.
    assert.match(
      (await a6g(["decision", "route", "--topic", "product", "--stakes", "high", "--confidence", "low"], as("planner"))).out,
      /^asked: .*\nPut it to the council: a6g council open <id> --topic product --stakes high --confidence low --headline/
    );
  });
});

describe("what the planner and a councillor read of the council", () => {
  const withCouncil = loadTeam(makeRepo(baseTeam({ board: "tasks", roles: { planner: {}, builder: {}, reviewer: {}, councillor: {} } })));
  const without = loadTeam(makeRepo(baseTeam({ board: "tasks" })));

  test("an optional read-only role, five at most, with its own instructions", () => {
    assert.deepEqual(withCouncil.problems, []);
    const lane = withCouncil.roles["councillor"];
    assert.deepEqual([lane?.readOnly, lane?.write, lane?.limit, lane?.model], [true, [], 5, "claude-opus-5-5"]);
    const agent = readFileSync(join(ROOT, "plugin", "agents", "councillor.md"), "utf8");
    assert.match(agent, /^name: councillor$/m);
    assert.match(agent, /^disallowedTools: Edit, Write, NotebookEdit$/m);
    assert.equal(without.roles["councillor"], undefined);
  });

  test("the planner's rules send its questions to the council, and both read the same seats, limits and result", () => {
    const planner = compile(withCouncil, "planner");
    assert.match(planner, /Council: this team has one\. Every question the working agreement asks goes to it before the operator/);
    assert.match(planner, /the question is \*\*asked\*\* \(`a6g council open <id>`, with the three: on this team it goes to the council first\)/);
    assert.match(planner, /`a6g council open <id> --topic … --stakes … --confidence … --headline "…" --options/);
    assert.match(planner, /## The council\n\nThis team has a council \(team\.json `roles\.councillor`\)/);
    assert.match(planner, /\| councillor \| `a6g-fixture-councillor` \| `"claude-opus-5-5"` \| `"shared"` \| 5 \| sits on the council from one seat/);
    const councillor = compile(withCouncil, "councillor");
    for (const text of [planner, councillor]) {
      assert.match(text, /- `risk`, risk: what could go wrong and how badly/);
      // Each seat's first principles, under its lens.
      assert.match(
        text,
        /- `risk`, risk: what could go wrong and how badly[^\n]*\n {2}- What exactly could happen: name the event, who it happens to, and whether it can be taken back\?/
      );
      assert.match(
        text,
        /- `skeptic`, the skeptic: [^\n]*\n {2}- What is the problem behind the question, and would it still be there if nothing were done\?/
      );
      assert.match(text, /\| `security` \| risk 3, engineering 3, user 2, skeptic 1, operator 1 \|/);
      assert.match(
        text,
        /The first 3 sit when a wrong call would cost little or something \(low or medium stakes\), all 5 when it would be costly \(high\)\./
      );
      assert.match(text, /Options: 2 or 3 from the planner, 5 in all; each seat may add one, .* The skeptic adds one, or says why there is none\./);
      assert.match(text, /from then 12 minutes for options, 10 for opinions, 8 for the debate/);
      assert.match(
        text,
        /a seat may name the one change that would make another option its first choice \(120 characters\)\. Where every seat that differs names one for the option that leads, there's one last question, with 5 minutes to answer/
      );
      assert.match(
        text,
        /\*\*Settled\*\* when every seat that sat ranked the same option first \(or took it, changed as the seats that differed asked, in the last question\), none of them at low confidence, no seat saying the question is the operator's to decide, and enough sat \(all 3 of a small council, 4 of a full one\)\. Whatever a wrong call would cost: the operator has the council decide for them where its seats agree, each having reasoned from first principles on its own ground\./
      );
    }
    assert.match(councillor, /`a6g council brief <task> --seat <seat>`: the question, its options, your lens and what to do next/);
    assert.match(councillor, /You read and weigh, and file nothing/);
    assert.match(
      councillor,
      /`a6g council confirm <task> --seat <seat> --accept --confidence low\|medium\|high --why "…"`, or `--decline --why "…"`: your answer to the last question/
    );
    const plain = compile(without, "planner");
    // The articles name the council for every team; a team without one gets none of its rules or commands.
    assert.doesNotMatch(plain, /## The council|Council: this team has one|a6g council/, "nothing on a team without one");
    assert.match(plain, /the question is \*\*asked\*\* \(`a6g task status <id> question`, with the three\)/);
    // A change of scope: never the planner's alone. With a council it goes there, the approver's too; with none it's asked.
    assert.match(planner, /`scope` always goes to the council until the operator's agreement says otherwise: it's never yours alone/);
    assert.match(plain, /`scope` is asked until the operator's agreement says otherwise\./);
    // What the team decides is part of the task graph, and work names the decision it follows from.
    for (const text of [planner, plain])
      assert.match(
        text,
        /Work that exists, or changes, because of a decision carries it: `a6g task add "…" --decision <id>`, `a6g task edit <id> --decision <id>`/
      );
    assert.match(planner, /A decision flagged for them \(every one the council settles is\) is drawn there as a team decision, dated/);
    const thresholds = { approval: { mode: "thresholds", maxSize: "M" } } as const;
    const withBoth = (raw: RawTeam): ReturnType<typeof loadTeam> => loadTeam(makeRepo(raw));
    const approver = compile(
      withBoth(baseTeam({ board: "tasks", ...thresholds, roles: { planner: {}, builder: {}, reviewer: {}, approver: {}, councillor: {} } })),
      "approver"
    );
    assert.match(
      approver,
      /On this team a change of scope goes to the council first, unless the operator's agreement keeps it theirs: the approver sends such a proposal back \(`a6g task research <id> --note "scope: /
    );
    assert.doesNotMatch(
      compile(withBoth(baseTeam({ board: "tasks", ...thresholds, roles: { planner: {}, builder: {}, reviewer: {}, approver: {} } })), "approver"),
      // The articles say it of every team; only a team with a council is told to do it.
      /On this team a change of scope goes to the council first/
    );
    const instructions = readFileSync(join(ROOT, "plugin", "agents", "planner.md"), "utf8");
    assert.match(instructions, /\*\*The council\.\*\* Where your rules list one/);
    assert.match(instructions, /- \*\*A councillor done\.\*\*/);
  });

  test("its context says where a council stands, and which questions with the operator none has weighed", () => {
    const task = (fields: Partial<Task> & { id: string }): Task => ({
      ...newTask({ team: "fixture", title: `task ${fields.id}`, kind: "research", status: "question", by: "planner", ...fields }),
      version: 1,
      ...fields,
    });
    const sitting = task({ id: "1", status: "triage", council: opened() });
    assert.match(
      summary([sitting], { approval: "thresholds", council: { running: 0 }, now: min(1) }),
      /Council c1 on #1 is proposing until .*: 0 of 3 opinions in; no member has arrived: start one councillor per seat \(user, operator, skeptic\), each briefed "Council on task 1, seat: <seat>"\./
    );
    const done = task({ id: "1", status: "triage", council: weighed(opened(), [["8,3"], ["9,2"], ["7,4"]]) });
    assert.match(
      councilLine(done.council as Council, done, min(3)) ?? "",
      /^Council c1 on #1 has finished \(3 of 3 opinions\): close it now, a6g council close 1 --recommend/
    );
    // The approver's escalation, an answered one, the design check-in, and one its council already weighed.
    const closed = closeCouncil(done.council as Council, { recommendation: "x", by: "planner" }, min(3));
    const answered = { at: new Date(min(9)).toISOString(), by: OPERATOR, text: "(a)", kind: "answer" as const };
    const all = [
      task({ id: "2" }),
      task({ id: "3", notes: [answered], createdAt: new Date(T0).toISOString() }),
      task({ id: "4", kind: "design" }),
      task({ id: "5", council: closed, ask: { reason: "r", recommendation: "(a) x", by: "planner", at: "", council: "c1" } }),
      task({ id: "6", status: "proposed" }),
    ];
    assert.deepEqual(
      unweighed(all).map((t) => t.id),
      ["2"]
    );
    assert.match(
      summary(all, { approval: "thresholds", council: { running: 0 } }),
      /With the operator, and no council has weighed it: #2\. Put it to the council now, so it reaches them with its options scored: a6g council open 2 --topic/
    );
    assert.doesNotMatch(summary(all, { approval: "thresholds" }), /council/i, "nothing on a team without one");
    assert.doesNotMatch(
      summary([...all, sitting], { approval: "thresholds", council: { running: 3 }, now: min(1) }),
      /no council has weighed/,
      "one at a time"
    );
  });
});

describe("the agreement's last two levels, at the command line", () => {
  // Scope left to the council, as by default: a scope question goes there whatever the level.
  const levelled = (store: ReturnType<typeof fileStore>, level: Agreement["level"]) =>
    store.controls.create(agreementControl("fixture", OPERATOR, { level, topics: { scope: "ask" }, council: ["scope"], notes: "" }));
  // The three seats of a scope question at medium stakes split two to one, and hold.
  const splitOn = async (as: ReturnType<typeof setup>["as"]): Promise<void> => {
    await a6g(["task", "add", "Order history"], as("planner"));
    assert.equal((await a6g(OPEN("1", "scope", "medium", "low"), as("planner"))).code, 0);
    for (const seat of ["operator", "business", "skeptic"]) await a6g(PASS("1", seat), as("councillor"));
    await a6g(OPINION("operator", "9", "2"), as("councillor"));
    await a6g(OPINION("business", "9", "2"), as("councillor"));
    await a6g(OPINION("skeptic", "2", "9"), as("councillor"));
    for (const seat of ["operator", "business", "skeptic"])
      assert.equal((await a6g(["council", "hold", "1", "--seat", seat, "--why", "Nothing new."], as("councillor"))).code, 0);
  };
  const CLOSE = ["council", "close", "1", "--recommend", "customers expect it", "--undo", "take the page down again"];

  test("at hands-off a council that didn't agree is the operator's question; at yours-only the lead decides on its ranking, flagged", async () => {
    const off = setup();
    await levelled(off.store(), "hands-off");
    await splitOn(off.as);
    const raised = await a6g(CLOSE, off.as("planner"));
    assert.equal(raised.code, 0, raised.out);
    assert.match(raised.out, /^Raised to the operator: /);
    assert.deepEqual([(await off.task()).status, (await off.store().decisions.all()).length], ["question", 0]);

    const { as, task, store } = setup();
    await levelled(store(), "yours-only");
    await splitOn(as);
    const before = (await task()).status;
    const decided = await a6g(CLOSE, as("planner"));
    assert.equal(decided.code, 0, decided.out);
    assert.match(
      decided.out,
      /^The council didn't agree \(2 seats \(operator, business\) ranked \(a\) first; 1 seat \(skeptic\) ranked \(b\) first\), and under the operator's yours-only agreement the lead planner decides on the council's ranking: \(a\) Only the customer, first on it\.\nRecorded as d1, flagged for the operator/
    );
    const after = await task();
    assert.deepEqual(
      [after.status, after.ask ?? null, after.council?.outcome?.result, after.council?.outcome?.verdict],
      [before, null, "settled", "contested"]
    );
    assert.equal(after.council?.outcome?.led, "under the operator's yours-only agreement the lead planner decides on the council's ranking");
    const [made] = await store().decisions.all();
    assert.deepEqual([made?.route, made?.decision], ["tell", "Only the customer"]);
    assert.match(
      made?.rule ?? "",
      /; the council didn't agree, and under the operator's yours-only agreement the lead planner decides on the council's ranking: 2 seats/
    );
    assert.match((await a6g(["council", "show", "1"], as("planner"))).out, /closed: decided by the lead planner on the council's ranking \(d1\): 2 seats/);
    // The agreement is read at the close: back at hands-off while it sits, and the same council is the operator's.
    const moved = setup();
    await levelled(moved.store(), "yours-only");
    await splitOn(moved.as);
    await levelled(moved.store(), "hands-off");
    assert.match((await a6g(CLOSE, moved.as("planner"))).out, /^Raised to the operator: /);
  });

  test("at on-its-own the council settles what would be the operator's: privacy with no seat saying what it keeps, and building work only they approve", async () => {
    const { as, task, store } = setup();
    await levelled(store(), "on-its-own");
    // Work over the team's size, which the approver sends up as the approval rules have it.
    await propose2(as, "1", "A loyalty scheme");
    const sendUp = [
      ...ESCALATE("1").slice(0, ESCALATE("1").indexOf("--builds")),
      "--builds",
      "a",
      "--drops",
      "b",
      ...ESCALATE("1").slice(ESCALATE("1").indexOf("--recommend")),
    ];
    assert.equal((await a6g(sendUp, as("approver"))).code, 0);
    // Not the approver's to approve yet: nothing has been decided for the operator.
    assert.equal((await a6g(["council", "open", "1", "--stakes", "medium", "--confidence", "low"], as("planner"))).code, 0);
    const sat = (await task()).council;
    assert.deepEqual([sat?.settles, sat?.guarded, sat?.theirBuild, sat?.builds], [true, undefined, undefined, "a"]);
    assert.equal(
      sat?.released,
      "the approval rules: size L is over this team's M (team.json approval), and their agreement is on-its-own: the council decides it for them"
    );
    for (const seat of ["operator", "business", "skeptic"]) await a6g(PASS("1", seat), as("councillor"));
    for (const seat of ["operator", "business", "skeptic"]) assert.equal((await a6g(OPINION(seat, "9", "2"), as("councillor"))).code, 0);
    const settled = await a6g(
      ["council", "close", "1", "--recommend", "repeat buyers are the brief's first aim", "--undo", "turn the points off"],
      as("planner")
    );
    assert.equal(settled.code, 0, settled.out);
    assert.match(settled.out, /^Settled by the council: \(a\) Yes, points per order\./);
    assert.match(
      settled.out,
      /\nThe approver sent #1 up as the operator's to approve, and under their agreement the council decided for them: \(a\) builds it as written\. Bring it back for the approver, who may approve it now and judges the rest \(a6g task status 1 proposed\), with a note naming d1\.\n$/
    );
    assert.deepEqual([(await task()).status, (await task()).sentUp ?? null, (await task()).ask ?? null], ["researching", null, null]);
    const [made] = await store().decisions.all();
    assert.match(
      made?.rule ?? "",
      /^the approval rules: size L is over this team's M \(team\.json approval\), and their agreement is on-its-own: the council decides it for them, and it settled it: every seat that sat/
    );
    // The approver approves what the council settled on building, and nobody else's settlement would let it.
    assert.equal((await a6g(["task", "status", "1", "proposed", "--reason", "d1: the council settled on building it"], as("planner"))).code, 0);
    const approved = await a6g(["task", "approve", "1", "--note", "As d1 settled it."], as("approver"));
    assert.equal(approved.code, 0, approved.out);
    assert.deepEqual([(await task()).status, (await task()).approval?.by], ["approved", "approver"]);

    // A privacy question: the three seats agree, none says what its choice keeps, and it's settled all the same.
    await a6g(["task", "add", "Order history"], as("planner"));
    assert.equal((await a6g(OPEN("2", "privacy", "medium", "low"), as("planner"))).code, 0);
    for (const seat of ["risk", "user", "operator"]) await a6g(PASS("2", seat), as("councillor"));
    for (const seat of ["risk", "user", "operator"]) assert.equal((await a6g(OPINION(seat, "9", "2", "high", "2"), as("councillor"))).code, 0);
    const privacy = await a6g(["council", "close", "2", "--recommend", "it's what they already do", "--undo", "hide them again"], as("planner"));
    assert.equal(privacy.code, 0, privacy.out);
    assert.match(privacy.out, /^Settled by the council: \(a\) Only the customer\./);
    assert.match(
      (await store().decisions.all()).at(-1)?.rule ?? "",
      /^privacy is the operator's \(Article 3\), and their agreement is on-its-own: the council decides it for them, and it settled it: /
    );
    assert.equal((await task("2")).status === "question", false);
  });

  // Work over the team's size, sent up as the approval rules have it, and settled by every seat on building it.
  const settledToBuildIt = async (as: ReturnType<typeof setup>["as"]): Promise<void> => {
    await propose2(as, "1", "A loyalty scheme");
    const sendUp = [
      ...ESCALATE("1").slice(0, ESCALATE("1").indexOf("--builds")),
      "--builds",
      "a",
      "--drops",
      "b",
      ...ESCALATE("1").slice(ESCALATE("1").indexOf("--recommend")),
    ];
    assert.equal((await a6g(sendUp, as("approver"))).code, 0);
    assert.equal((await a6g(["council", "open", "1", "--stakes", "medium", "--confidence", "low"], as("planner"))).code, 0);
    for (const seat of ["operator", "business", "skeptic"]) await a6g(PASS("1", seat), as("councillor"));
    for (const seat of ["operator", "business", "skeptic"]) await a6g(OPINION(seat, "9", "2"), as("councillor"));
    const closed = await a6g(
      ["council", "close", "1", "--recommend", "repeat buyers are the brief's first aim", "--undo", "turn the points off"],
      as("planner")
    );
    assert.match(closed.out, /^Settled by the council: \(a\) Yes, points per order\./);
    assert.equal((await a6g(["task", "status", "1", "proposed", "--reason", "d1: the council settled on building it"], as("planner"))).code, 0);
  };

  test("a settlement on building it lets the approver approve only while it stands: not once it's overturned, the level is lower, or the task was scored again", async () => {
    // Overturned by the operator: their review is the last word on it.
    const undone = setup();
    await levelled(undone.store(), "on-its-own");
    await settledToBuildIt(undone.as);
    assert.equal((await a6g(["decision", "review", "d1", "overturn", "--note", "Not this quarter."], undone.as(null))).code, 0);
    const refused = await a6g(["task", "approve", "1"], undone.as("approver"));
    assert.equal(refused.code, 2);
    assert.match(refused.out, /size L, over this team's M, is the operator's to approve/);
    // The slider moved back before the approver got to it: at that level such work is theirs.
    const lowered = setup();
    await levelled(lowered.store(), "on-its-own");
    await settledToBuildIt(lowered.as);
    await levelled(lowered.store(), "hands-off");
    assert.match((await a6g(["task", "approve", "1"], lowered.as("approver"))).out, /is the operator's to approve/);
    // Scored again since: a larger task than the council read.
    const grown = setup();
    await levelled(grown.store(), "on-its-own");
    await settledToBuildIt(grown.as);
    const again = [...SCORE.slice(0, -1), "XL", "--why", "repeat buyers", "--asked", "the operator", "--simplify", "a code", "--simplest", "points"];
    assert.equal((await a6g(["task", "score", "1", ...again], grown.as("planner"))).code, 0);
    assert.match((await a6g(["task", "approve", "1"], grown.as("approver"))).out, /size XL, over this team's M, is the operator's to approve/);
    // And as it stands, it's approved (the test above); the planner still approves nothing of its own.
    const own = setup();
    await levelled(own.store(), "on-its-own");
    await settledToBuildIt(own.as);
    assert.equal((await a6g(["task", "approve", "1"], own.as("planner"))).code, 2);
    assert.equal((await a6g(["task", "approve", "1"], own.as("approver"))).code, 0);
  });

  test("the seats split on building it, or nobody comes: it's the operator's at the last level too, and their yes approves it", async () => {
    const { as, task, store } = setup();
    await levelled(store(), "on-its-own");
    await propose2(as, "1", "A loyalty scheme");
    const sendUp = [
      ...ESCALATE("1").slice(0, ESCALATE("1").indexOf("--builds")),
      "--builds",
      "a",
      "--drops",
      "b",
      ...ESCALATE("1").slice(ESCALATE("1").indexOf("--recommend")),
    ];
    assert.equal((await a6g(sendUp, as("approver"))).code, 0);
    assert.equal((await a6g(["council", "open", "1", "--stakes", "medium", "--confidence", "low"], as("planner"))).code, 0);
    for (const seat of ["operator", "business", "skeptic"]) await a6g(PASS("1", seat), as("councillor"));
    await a6g(OPINION("operator", "9", "2"), as("councillor"));
    await a6g(OPINION("business", "9", "2"), as("councillor"));
    await a6g(OPINION("skeptic", "2", "9"), as("councillor"));
    for (const seat of ["operator", "business", "skeptic"]) await a6g(["council", "hold", "1", "--seat", seat, "--why", "Nothing new."], as("councillor"));
    const raised = await a6g(
      ["council", "close", "1", "--recommend", "repeat buyers are the brief's first aim", "--undo", "turn the points off"],
      as("planner")
    );
    assert.equal(raised.code, 0, raised.out);
    assert.match(
      raised.out,
      /^Raised to the operator: .*\nThe council didn't settle it \(the seats didn't agree on \(a\), which builds work only the operator approves, and that isn't the lead planner's to decide\): 2 seats/
    );
    const asked = await task();
    assert.deepEqual([asked.status, asked.ask?.builds, (await store().decisions.all()).length], ["question", "a", 0]);
    assert.match(
      asked.ask?.rule ?? "",
      /and their agreement is on-its-own: the council decides it for them; the council didn't agree \(.*\), and the seats didn't agree on \(a\)/
    );
    assert.match(
      (await a6g(["task", "answer", "1", "--recommended"], as(null))).out,
      /Approved, as your answer takes the option that builds it as written/
    );
  });

  test("on a team with no council the last level leaves the planner the topics, never a direction proposal, a journey's end or work only the operator approves; an overturn takes a topic back", async () => {
    const { as, task, store } = setup(baseTeam({ board: "tasks", roles: { planner: {}, builder: {}, reviewer: {}, approver: {} } }));
    await store().controls.create(agreementControl("fixture", OPERATOR, { level: "on-its-own", topics: {}, notes: "" }));
    await a6g(["task", "add", "Order history"], as("planner"));
    const QUESTION = [
      "--stakes",
      "medium",
      "--confidence",
      "low",
      "--headline",
      "Who sees past orders?",
      "--recommend",
      "only the customer",
      "--reason",
      "it's theirs",
    ];
    // A privacy question is the planner's to decide here, recorded and flagged.
    const yours = await a6g(["task", "status", "1", "question", "--topic", "privacy", ...QUESTION], as("planner"));
    assert.equal(yours.code, 2);
    assert.match(
      yours.out,
      /this one is yours to decide \(privacy is the operator's \(Article 3\), and their agreement is on-its-own: decided for them, and flagged\)/
    );
    const RECORD = [
      "decision",
      "record",
      "Who sees past orders?",
      "--decided",
      "Only the customer",
      "--because",
      "The direction puts trust first",
      "--stakes",
      "medium",
      "--confidence",
      "low",
      "--undo",
      "show them to support again",
    ];
    const made = await a6g([...RECORD, "--topic", "privacy", "--task", "1"], as("planner"));
    assert.equal(made.code, 0, made.out);
    assert.deepEqual([(await store().decisions.all())[0]?.route, (await task()).status === "question"], ["tell", false]);
    // Overturned: privacy is theirs again until they set the agreement anew, and both commands say so.
    assert.equal((await a6g(["decision", "review", "d1", "overturn", "--note", "Support needs them."], as(null))).code, 0);
    assert.match(
      (await a6g([...RECORD, "--topic", "privacy", "--task", "1"], as("planner"))).out,
      /this one is the operator's to decide \(privacy is the operator's \(Article 3\), and they overturned d1, decided for them on it: it's theirs again until they set the agreement anew\)/
    );
    assert.equal((await a6g(["task", "status", "1", "question", "--topic", "privacy", ...QUESTION], as("planner"))).code, 0);
    assert.match((await task()).ask?.rule ?? "", /they overturned d1/);
    // Another topic of theirs is still the team's.
    assert.match(
      (await a6g(["decision", "route", "--topic", "rules", "--stakes", "low", "--confidence", "high"], as("planner"))).out,
      /^decided and flagged: rules is the operator's/
    );
    // Work over the team's size still goes to them: there's no council to weigh it, and the planner approves nothing of its own.
    await propose2(as, "2", "A loyalty scheme");
    const up = await a6g(ESCALATE("2"), as("approver"));
    assert.equal(up.code, 0, up.out);
    assert.deepEqual([(await task("2")).status, (await task("2")).ask?.by], ["question", "approver"]);
  });
});
