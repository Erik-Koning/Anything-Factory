// What waits on the operator (server/inbox.ts): the options and recommendation read out of a question, what it holds
// up, answered and settled ones, and the answer as the planner reads it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { newTask, OPERATOR, type Status, type Task, withEvent } from "../../../lib/tasks/model.ts";
import { standDown } from "../../../lib/tasks/council.ts";
import { earlierWords, fromWhom, lastQuestion, optionView, outcomeWords, seatViews, sentUp, unknowns } from "../../server/council-view.ts";
import { agreedCouncil, amendedCouncil, councilDecision, councilQuestion, splitCouncil } from "../e2e/councils.ts";
import {
  answerText,
  asRecommended,
  choicesIn,
  inbox,
  mentions,
  recommendationIn,
  recommendedKey,
  shownAs,
  waitingCount,
  waitingOf,
  withoutChoices,
} from "../../server/inbox.ts";

let next = 1;
const task = (status: Status, fields: Partial<Task> = {}): Task => ({
  ...newTask({ team: "shop", title: `task ${next}`, kind: "feature", status, by: "planner", ...fields }),
  id: String(next++),
  version: 1,
});
const moved = (t: Task, to: Status, by: string, why: string, at: string): Task => {
  const done = withEvent({ ...t, status: to }, by, `${t.status} → ${to}: ${why}`, { from: t.status, to });
  return { ...done, history: done.history.map((e, i, all) => (i === all.length - 1 ? { ...e, at } : e)) };
};

const ASKED = [
  "These pages are hidden in production. Options: (a) keep them hidden until the operator opens each one;",
  "(b) open them behind the same role checks they use locally; (c) open the customer-facing ones and keep /admin hidden.",
  "Recommendation: (a) for now, decided page by page at release; the team adds nothing that depends on them. This changes who sees data.",
].join(" ");

test("choicesIn reads (a), (b), (c) from Options: up to the recommendation", () => {
  assert.deepEqual(choicesIn(ASKED), [
    { key: "a", text: "keep them hidden until the operator opens each one" },
    { key: "b", text: "open them behind the same role checks they use locally" },
    { key: "c", text: "open the customer-facing ones and keep /admin hidden" },
  ]);
  // A lone mention of an option, or letters out of order, isn't a list of them.
  assert.deepEqual(choicesIn("It hangs on #39: option (c), which records a different fact from (a)/(b)."), []);
  assert.deepEqual(choicesIn("Either (b) this or (c) that."), []);
  assert.deepEqual(choicesIn("No options here."), []);
  // A parenthesis inside an option stays in it.
  assert.equal(
    choicesIn("Options: (a) the draft (shown in the branch: what we keep); (b) yours.")[0]?.text,
    "the draft (shown in the branch: what we keep)"
  );
});

test("recommendationIn takes the first sentence, and recommendedKey the option it names", () => {
  const rec = recommendationIn(ASKED);
  assert.equal(rec, "(a) for now, decided page by page at release; the team adds nothing that depends on them.");
  assert.equal(recommendedKey(rec), "a");
  assert.equal(
    recommendationIn("Whether a screen is wanted; recommendation if yes: own staff only, until it opens (#40)."),
    "own staff only, until it opens (#40)."
  );
  assert.equal(recommendedKey("own staff only"), null);
  assert.equal(recommendationIn("Nothing recommended here"), null);
});

test("withoutChoices keeps what comes before the options and after the recommendation's sentence", () => {
  assert.equal(withoutChoices(ASKED), "These pages are hidden in production. This changes who sees data.");
  assert.equal(
    withoutChoices("Whether a screen is wanted and for whom; recommendation if yes: own staff only (#40)."),
    "Whether a screen is wanted and for whom."
  );
  assert.equal(withoutChoices("Options: (a) yes; (b) no."), "");
  assert.equal(withoutChoices("No options here."), "No options here.");
});

test("a question is read from the newest note by the team that puts it, else the description", () => {
  const finding = task("question", {
    kind: "ux",
    body: "The first name shows to donors, with no warning.",
    notes: [
      { at: "2026-11-01T23:38:00.000Z", by: "ux-specialist", text: "Screens attached." },
      { at: "2026-11-01T23:40:00.000Z", by: "planner", text: `For the operator: who sees a name is yours. ${ASKED}` },
      { at: "2026-11-01T23:50:00.000Z", by: OPERATOR, text: "Recommendation: whatever you think (c)" },
    ],
  });
  const w = waitingOf(finding, [finding]);
  assert.equal(w.question.by, "planner");
  assert.deepEqual(
    w.choices.map((c) => [c.key, c.recommended]),
    [
      ["a", true],
      ["b", false],
      ["c", false],
    ]
  );
  const plain = waitingOf(task("question", { body: "Which words?" }), []);
  assert.deepEqual([plain.question.text, plain.question.by, plain.choices, plain.recommendation], ["Which words?", null, [], null]);
});

test("waitingOf takes the reason and the recommendation from the team's ask, else from the task's own words", () => {
  const asked = {
    ...moved(
      task("proposed", { body: "Options: (a) keep it; (b) drop it. Recommendation: (a), for now." }),
      "question",
      "planner",
      "yours",
      "2026-11-01T10:00:00.000Z"
    ),
    ask: { reason: "it changes what donors see", recommendation: "(b): nobody uses it", by: "approver", at: "2026-11-01T10:00:00.000Z" },
  };
  const w = waitingOf(asked, [asked]);
  assert.deepEqual(
    [w.why, w.whyFrom, w.recommendation, w.recommendationFrom, w.askedBy],
    ["it changes what donors see", "asked", "(b): nobody uses it", "asked", "approver"]
  );
  assert.deepEqual(
    w.choices.map((c) => [c.key, c.recommended]),
    [
      ["a", false],
      ["b", true],
    ]
  );
  const before = waitingOf(moved(task("proposed"), "question", "planner", "it's yours", "2026-11-01T10:00:00.000Z"), []);
  assert.deepEqual([before.why, before.whyFrom, before.recommendation, before.recommendationFrom], ["it's yours", "inferred", null, null]);
  assert.equal(w.headline, null, "an ask from before headlines leads with the title");
});

test("an ask with a headline and options is answered from them: its options over any in the task's words", () => {
  const asked = {
    ...moved(
      task("proposed", { body: "Options: (a) a PDF route with the receipt's fields; (b) nothing new. Recommendation: (b)." }),
      "question",
      "planner",
      "yours",
      "2026-11-01T10:00:00.000Z"
    ),
    ask: {
      reason: "it's a new thing donors get, and printing costs nothing to run",
      recommendation: "(a) holiday gifts are the season's biggest ask",
      headline: "Let donors print their gift as a card?",
      options: ["Yes, a printable card after payment", "Not now: the receipt is enough"],
      by: "planner",
      at: "2026-11-01T10:00:00.000Z",
    },
  };
  const w = waitingOf(asked, [asked]);
  assert.equal(w.headline, "Let donors print their gift as a card?");
  assert.deepEqual(
    w.choices.map((c) => [c.key, c.text, c.recommended]),
    [
      ["a", "Yes, a printable card after payment", true],
      ["b", "Not now: the receipt is enough", false],
    ]
  );
  // The answer says the option in the words the operator saw.
  assert.deepEqual(answerText("a", "", w), { text: "(a) Yes, a printable card after payment." });
  // A headline the team changed is a question the form wasn't drawn with.
  assert.notEqual(shownAs(w), shownAs({ ...w, headline: "Let donors print a card?" }));
});

test("waitingOf says who asked, why, since when, and what it holds up", () => {
  const journey = task("approved", { kind: "journey", title: "Register a person" });
  const q = moved(
    task("proposed", { parent: journey.id, body: "Ask together with #99 and #1000." }),
    "question",
    "approver",
    "privacy is the operator's",
    "2026-11-01T23:14:00.000Z"
  );
  const after = task("approved", { after: [q.id] });
  const doneAfter = task("done", { after: [q.id] });
  const other = task("question", { id: "99" } as Partial<Task>);
  const w = waitingOf(q, [journey, q, after, doneAfter, { ...other, id: "99" }]);
  assert.equal(w.askedBy, "approver");
  assert.equal(w.why, "privacy is the operator's");
  assert.equal(w.since, "2026-11-01T23:14:00.000Z");
  assert.equal(w.journey?.id, journey.id);
  assert.deepEqual(
    w.holds.map((t) => t.id),
    [after.id]
  );
  assert.deepEqual(
    w.related.map((t) => t.id),
    ["99"]
  );
  assert.deepEqual(mentions("#21 and #39, #21 again, not #0"), ["21", "39"]);
});

test("inbox: questions and blocked work longest waiting first, answered ones apart, settled ones newest first", () => {
  const old = moved(task("proposed"), "question", "planner", "yours", "2026-11-01T10:00:00.000Z");
  const recent = moved(task("proposed"), "question", "planner", "yours", "2026-11-01T12:00:00.000Z");
  // Blocked work raised to the operator waits on them; a block the team sorts out (or that waits on other tasks) doesn't.
  const stuck = {
    ...moved(task("building"), "blocked", "planner", "needs a key", "2026-11-01T11:00:00.000Z"),
    ask: { reason: "only you hold the carrier's key", recommendation: "add it to the vault", by: "planner", at: "2026-11-01T11:00:00.000Z" },
  };
  const folded = {
    ...moved(task("triage"), "blocked", "planner", "folded into #3", "2026-11-01T11:30:00.000Z"),
    wait: { on: ["3"], then: "close" as const, by: "planner", at: "2026-11-01T11:30:00.000Z" },
  };
  const answered = {
    ...moved(task("proposed"), "question", "planner", "yours", "2026-11-01T09:00:00.000Z"),
    notes: [{ at: "2026-11-01T13:00:00.000Z", by: OPERATOR, text: "(b)", kind: "answer" as const }],
  };
  const journey = task("blocked", { kind: "journey" });
  const settledQ = {
    ...moved(
      moved(task("proposed"), "question", "planner", "yours", "2026-11-01T08:00:00.000Z"),
      "approved",
      "planner",
      "the operator chose (a)",
      "2026-11-01T14:00:00.000Z"
    ),
    notes: [{ at: "2026-11-01T13:30:00.000Z", by: OPERATOR, text: "(a)", kind: "answer" as const }],
  };
  const longAgo = moved(
    moved(task("proposed"), "question", "planner", "yours", "2026-09-01T08:00:00.000Z"),
    "rejected",
    "operator",
    "no",
    "2026-09-02T08:00:00.000Z"
  );
  const all = [recent, old, stuck, folded, answered, journey, settledQ, longAgo];
  const box = inbox(all, { now: Date.parse("2026-11-02T00:00:00.000Z") });
  assert.deepEqual(
    box.questions.map((w) => w.task.id),
    [old.id, recent.id]
  );
  assert.deepEqual(
    box.blocked.map((w) => w.task.id),
    [stuck.id]
  );
  assert.deepEqual(
    box.answered.map((w) => w.task.id),
    [answered.id]
  );
  assert.deepEqual(
    box.settled.map((s) => [s.task.id, s.to, s.answer?.text]),
    [[settledQ.id, "approved", "(a)"]]
  );
  assert.equal(waitingCount(all), 3);
});

test("answerText: an option, the recommendation, or the operator's own words, with anything added", () => {
  const offered = { choices: [{ key: "a", text: "keep them hidden" }], recommendation: "(a) for now." };
  assert.deepEqual(answerText("a", "", offered), { text: "(a) keep them hidden." });
  assert.deepEqual(answerText("recommended", "  But tell me first.  ", offered), {
    text: "Go with your recommendation: (a) for now.\n\nBut tell me first.",
  });
  assert.deepEqual(answerText("other", "Open /orders only.", offered), { text: "Open /orders only." });
  assert.deepEqual(answerText("other", " ", offered), { problem: "Choose an option, or write your answer." });
  assert.deepEqual(answerText("", "", { choices: [], recommendation: null }), { problem: "Write your answer." });
  assert.deepEqual(answerText("z", "x", offered), { problem: "Choose one of the options, or write your own answer." });
  assert.deepEqual(answerText("recommended", "", { choices: [], recommendation: null }), {
    problem: "Choose one of the options, or write your own answer.",
  });
});

test("asRecommended: the recommendation as it stood, or the option it names, with nothing added", () => {
  const offered = {
    choices: [
      { key: "a", text: "keep them hidden" },
      { key: "b", text: "open them" },
    ],
    recommendation: "(b) behind the same sign-in.",
  };
  assert.equal(asRecommended("recommended", "", offered), true);
  assert.equal(asRecommended("b", "  ", offered), true);
  // Another option, their own words, or the recommendation with a condition, is the operator's own answer.
  assert.equal(asRecommended("a", "", offered), false);
  assert.equal(asRecommended("other", "Open /orders only.", offered), false);
  assert.equal(asRecommended("b", "But tell me first.", offered), false);
  assert.equal(asRecommended("recommended", "But tell me first.", offered), false);
  // A recommendation that names no option is taken only as itself; with none, nothing is.
  assert.equal(asRecommended("a", "", { choices: offered.choices, recommendation: "wait a week" }), false);
  assert.equal(asRecommended("recommended", "", { choices: [], recommendation: "wait a week" }), true);
  assert.equal(asRecommended("recommended", "", { choices: [], recommendation: null }), false);
  assert.equal(asRecommended("z", "", offered), false);
});

test("shownAs: the answer form's token changes with what the form offers, and with nothing else", () => {
  const at = "2026-11-01T10:00:00.000Z";
  const asked = moved(
    task("approved", {
      body: "Guests can't see orders. Options: (a) keep them hidden; (b) open them to signed-in customers.",
      ask: { reason: "who sees orders is the operator's", recommendation: "(b) open them to signed-in customers", by: "planner", at },
    }),
    "question",
    "planner",
    "who sees orders is the operator's",
    at
  );
  const token = (t: Task): string => shownAs(waitingOf(t, [t]));
  const before = token(asked);
  assert.match(before, /^[0-9a-f]{16}$/);
  assert.equal(token({ ...asked, version: 7, updatedAt: "2026-11-02T00:00:00.000Z" }), before, "the same question, written again");
  // A member's note with no options in it, and the operator's own answer, leave the form as it was.
  const noted = { ...asked, notes: [...asked.notes, { at, by: "builder", text: "The orders table has 40 rows today." }] };
  assert.equal(token(noted), before);
  assert.equal(token({ ...asked, notes: [...asked.notes, { at, by: OPERATOR, text: "(a) keep them hidden.", kind: "answer" as const }] }), before);
  // Another recommendation, another reason, or a note that puts the options another way: not the form that was read.
  const other = (ask: Partial<NonNullable<Task["ask"]>>): Task => ({ ...asked, ask: asked.ask ? { ...asked.ask, ...ask } : undefined }) as Task;
  assert.notEqual(token(other({ recommendation: "(a) keep them hidden" })), before);
  assert.notEqual(token(other({ reason: "a customer complained" })), before);
  const reput = { ...asked, notes: [...asked.notes, { at, by: "planner", text: "Options: (a) open them to everyone; (b) keep them hidden." }] };
  assert.notEqual(token(reput), before);
  // The same key is another option now: what an answer by key would be read against.
  assert.equal(waitingOf(reput, [reput]).choices[0]?.text, "open them to everyone");
  // The principle the question carries is confirmed as it was read: one the team changed is another form.
  assert.equal(waitingOf(asked, [asked]).principle, null);
  const principled = other({ principle: " Orders are read only by the customer who placed them " });
  assert.equal(waitingOf(principled, [principled]).principle, "Orders are read only by the customer who placed them");
  assert.notEqual(token(principled), before);
  assert.notEqual(token(other({ principle: "Signed-in customers read each other's orders" })), token(principled));
});

test("a question its council weighed carries each option's score, in the ranking's order, and who added it", () => {
  const asked: Task = { ...newTask({ team: "shop", by: "planner", ...councilQuestion() }), id: "70", version: 1 };
  const w = waitingOf(asked, [asked]);
  assert.equal(w.council?.id, "c1");
  assert.equal(w.sitting, null);
  assert.equal(w.headline, "Offer free returns on every order?");
  // The highest score first; each option keeps its letter, and the answer is read by it.
  assert.deepEqual(
    w.choices.map((c) => [c.key, c.score, c.firsts, c.by, c.recommended]),
    [
      ["b", 72, 3, "planner", true],
      ["a", 60, 2, "planner", false],
      ["d", 52, 0, "skeptic", false],
      ["c", 35, 0, "planner", false],
    ]
  );
  assert.deepEqual(answerText("d", "", w), { text: "(d) Free returns on a customer's first order only." });
  assert.equal(asRecommended("b", "", w), true);
  assert.match(w.task.ask?.rule ?? "", /is asked, and the council didn't agree \(3 seats \(operator, skeptic, business\) ranked \(b\) first/);

  // The ranking is part of what the form offers: without it, or with another, it isn't the form that was read.
  const before = shownAs(w);
  const bare = { ...asked, ask: asked.ask ? { ...asked.ask, council: undefined } : null } as Task;
  const unweighed = waitingOf(bare, [bare]);
  assert.equal(unweighed.council, null, "an ask that names no council shows none, whatever the task holds");
  assert.deepEqual(
    unweighed.choices.map((c) => [c.key, c.score]),
    [
      ["a", undefined],
      ["b", undefined],
      ["c", undefined],
      ["d", undefined],
    ]
  );
  assert.notEqual(shownAs(unweighed), before);
  const council = splitCouncil();
  const moved = {
    ...asked,
    council: { ...council, opinions: council.opinions.map((o) => (o.seat === "user" ? { ...o, scores: { ...o.scores, a: 10 } } : o)) },
  };
  assert.notEqual(shownAs(waitingOf(moved, [moved])), before);
  assert.equal(shownAs(waitingOf({ ...asked, version: 9 }, [asked])), before, "the same question and the same ranking");
});

test("a council still at work on a question that waits is said, and scores nothing yet", () => {
  const closed = splitCouncil();
  const { outcome: _closed, ...open } = closed;
  const escalated: Task = {
    ...newTask({
      team: "shop",
      title: "A loyalty scheme",
      kind: "feature",
      status: "question",
      by: "planner",
      ask: {
        reason: "larger than the approver may approve",
        recommendation: "(a) after checkout is done",
        options: ["Build it", "Not now"],
        by: "approver",
        at: closed.openedAt,
      },
      council: open,
    }),
    id: "71",
    version: 1,
  };
  const w = waitingOf(escalated, [escalated]);
  assert.equal(w.council, null);
  assert.equal(w.sitting?.id, "c1");
  assert.deepEqual(
    w.choices.map((c) => [c.key, c.score]),
    [
      ["a", undefined],
      ["b", undefined],
    ]
  );
  assert.equal(inbox([escalated]).questions.length, 1);
});

test("what each seat reasons from, a seat's word that the question is the operator's, and what couldn't be checked", () => {
  const agreed = agreedCouncil();
  // Every seat's ground is shown before its reasoning.
  assert.match(seatViews(agreed).find((s) => s.seat === "user")?.opinion?.ground ?? "", /^After paying, people come back to the page/);
  assert.deepEqual(sentUp(agreed), []);
  assert.deepEqual(unknowns(agreed), [{ seat: "skeptic", name: "The skeptic", what: "whether the carrier's estimate is good enough to show as a date" }]);
  assert.equal(agreed.outcome?.result, "settled", "what a seat couldn't check stops nothing");
  // One seat says it's the operator's: the council agreed, and it reaches them all the same, with that reason.
  const WHY = "It changes what the shop promises a customer, which you wrote.";
  const sent = agreedCouncil({ theirs: WHY });
  assert.deepEqual([sent.outcome?.verdict, sent.outcome?.result], ["clear", "asked"]);
  assert.deepEqual(sentUp(sent), [{ seat: "user", name: "The people who use it", why: WHY }]);
  assert.equal(seatViews(sent).find((s) => s.seat === "user")?.opinion?.theirs, WHY);
  assert.equal(outcomeWords(sent, true), "The council agreed, and it's yours to decide all the same.");
  assert.match(
    councilQuestion(sent).ask?.rule ?? "",
    /the council agreed \(.*; the user seat asked that the operator decide \(It changes what the shop promises/
  );
});

test("the last question: the option that led, what the seats would change in it, and who'd take it so", () => {
  // None was put where the seats agreed, or where a seat that differed named no change.
  assert.equal(lastQuestion(agreedCouncil()), null);
  assert.equal(lastQuestion(splitCouncil()), null);
  const taken = amendedCouncil();
  assert.deepEqual([taken.outcome?.verdict, taken.outcome?.result], ["clear", "settled"]);
  assert.deepEqual(lastQuestion(taken), {
    key: "d",
    text: "Next opening only: after closing, orders are for next morning; no day to pick",
    changes: [{ seat: "business", name: "The business", change: "next-morning orders closing at a set evening time" }],
    would: ["operator", "business", "skeptic"],
    wouldNot: [],
    silent: [],
    taken: true,
  });
  const business = seatViews(taken).find((s) => s.seat === "business")?.opinion;
  assert.deepEqual(business?.reply?.wants, { key: "d", change: "next-morning orders closing at a set evening time" });
  assert.deepEqual(business?.confirm, {
    accepts: true,
    confidence: "medium",
    text: "With a cutoff it wins the same orders and gives a fixed bake count.",
  });
  assert.equal(
    councilDecision("d1", taken).decision,
    "Next opening only: after closing, orders are for next morning; no day to pick, with: next-morning orders closing at a set evening time"
  );
  // One seat wouldn't: it's the operator's, and the page says who would and who wouldn't.
  const declined = amendedCouncil({ accept: false });
  assert.deepEqual([declined.outcome?.verdict, declined.outcome?.result], ["contested", "asked"]);
  const asked = lastQuestion(declined);
  assert.deepEqual([asked?.taken, asked?.would, asked?.wouldNot], [false, ["business", "skeptic"], ["operator"]]);
  assert.deepEqual(seatViews(declined).find((s) => s.seat === "operator")?.opinion?.confirm, {
    accepts: false,
    confidence: null,
    text: "A cutoff is one more thing a regular can get wrong at night.",
  });
  assert.equal(outcomeWords(declined, true), "The council didn't agree, so it's yours to decide.");
});

test("the council's views: an option seat by seat, each seat's reasoning, and what came of it in words", () => {
  const council = splitCouncil();
  const b = optionView(council, "b");
  assert.deepEqual([b?.place, b?.voters, b?.seated, b?.ranked.score], [1, 5, 5, 72]);
  assert.deepEqual(
    b?.seats.map((s) => [s.seat, s.weight, s.score, s.first]),
    [
      ["user", 3, 6, false],
      ["operator", 2, 8, true],
      ["skeptic", 2, 8, true],
      ["business", 2, 8, true],
      ["experience", 2, 7, false],
    ]
  );
  assert.equal(b?.seats[0]?.name, "The people who use it");
  assert.equal(b?.seats[3]?.note, "most orders clear 50 dollars, so few pay and the cost is bounded");
  const d = optionView(council, "d");
  assert.equal(fromWhom(d?.option ?? { by: "planner" }), "the skeptic seat");
  assert.equal(optionView(council, "z"), null);
  const skeptic = seatViews(council).find((s) => s.seat === "skeptic");
  assert.equal(skeptic?.opinion?.first, "b");
  assert.deepEqual([skeptic?.opinion?.reply?.held, skeptic?.opinion?.reply?.before?.find((x) => x.key === "d")?.score], [false, 8]);
  assert.equal(seatViews(council).find((s) => s.seat === "user")?.opinion?.reply?.held, true);
  // A seat that gave no opinion in time is still listed, with none.
  const short = { ...council, opinions: council.opinions.filter((o) => o.seat !== "experience") };
  assert.equal(optionView(short, "a")?.seats.at(-1)?.score, null);
  assert.equal(seatViews(short).at(-1)?.opinion, null);
  assert.equal(outcomeWords(council, true), "The council didn't agree, so it's yours to decide.");
  assert.equal(outcomeWords(council, false), "The council didn't agree, so it's the operator's to decide.");
  assert.equal(outcomeWords(agreedCouncil(), true), "The council settled it, and flagged it for you to review.");
  const advised = agreedCouncil();
  assert.equal(
    outcomeWords({ ...advised, outcome: advised.outcome ? { ...advised.outcome, result: "asked" } : undefined } as typeof advised, true),
    "The council agreed, and it's yours to decide all the same."
  );
});

test("a council nobody sat on scores nothing; one too few sat on scores what they gave, and says how few", () => {
  const closed = splitCouncil();
  const base: Task = { ...newTask({ team: "shop", by: "planner", ...councilQuestion() }), id: "72", version: 1 };
  // Called, and no member arrived: closed with no opinion at all, the planner's own pick as the recommendation.
  const empty = {
    ...closed,
    opinions: [],
    outcome: closed.outcome
      ? {
          ...closed.outcome,
          verdict: "no-quorum" as const,
          why: "none of the 5 seats gave an opinion, and 4 make a council",
          scores: { a: 0, b: 0, c: 0, d: 0 },
        }
      : undefined,
  } as typeof closed;
  const none = waitingOf({ ...base, council: empty }, []);
  assert.equal(none.council?.id, "c1");
  assert.deepEqual([none.weighedBy, none.short], [0, true]);
  assert.deepEqual(
    none.choices.map((c) => [c.key, c.score, c.recommended]),
    [
      ["a", undefined, false],
      ["b", undefined, true],
      ["c", undefined, false],
      ["d", undefined, false],
    ],
    "in the question's own order, with no scores"
  );
  assert.equal(outcomeWords(empty, true), "Too few seats gave an opinion to make a council, so it's yours to decide.");
  // Two of five sat: their scores show, in their order, and it's said that they were few.
  const two = { ...closed, opinions: closed.opinions.filter((o) => o.seat === "user" || o.seat === "business") };
  const few = waitingOf({ ...base, council: two }, []);
  assert.deepEqual([few.weighedBy, few.short], [2, true]);
  assert.deepEqual(
    few.choices.map((c) => c.key),
    ["a", "b", "c", "d"].sort((x, y) => (few.choices.find((c) => c.key === y)?.score ?? 0) - (few.choices.find((c) => c.key === x)?.score ?? 0))
  );
  assert.ok(few.choices.every((c) => typeof c.score === "number"));
  assert.equal(optionView(two, "a")?.voters, 2);
  // A whole council isn't short.
  assert.deepEqual([waitingOf(base, []).weighedBy, waitingOf(base, []).short], [5, false]);
});

test("a council that stood down scores no question, and says nothing came of it; a second council names the first", () => {
  const closed = splitCouncil();
  const { outcome: _closed, ...open } = closed;
  // The operator answered while it sat (a6g council close then stands it down): nothing decided, nothing asked.
  const moot = standDown(open, "the operator answered #73 while it sat", "planner", Date.parse(closed.openedAt) + 20 * 60_000);
  assert.equal(moot.outcome?.result, "moot");
  assert.equal(outcomeWords(moot, true), "Nothing came of the council: the operator answered #73 while it sat.");
  // Even were an ask to name it, its scores are nobody's ranking.
  const base: Task = { ...newTask({ team: "shop", by: "planner", ...councilQuestion() }), id: "73", version: 1 };
  const w = waitingOf({ ...base, council: moot }, []);
  assert.deepEqual([w.council, w.sitting, w.weighedBy], [null, null, 0]);
  assert.ok(w.choices.every((c) => c.score === undefined));
  assert.equal(earlierWords(closed, true), null);
  assert.equal(
    earlierWords(
      {
        earlier: { id: "c1", result: "asked", why: "3 seats (operator, skeptic, business) ranked (b) first; 2 seats (user, experience) ranked (a) first" },
      },
      true
    ),
    "An earlier council on this task (c1) left it with you: 3 seats (operator, skeptic, business) ranked (b) first; 2 seats (user, experience) ranked (a) first."
  );
  assert.equal(
    earlierWords({ earlier: { id: "c1", result: "moot", why: "the operator answered it" } }, false),
    "An earlier council on this task (c1) came to nothing: the operator answered it."
  );
});

test("a check that's the operator's to give waits until it's given, or what it was about has moved on", () => {
  const sha = "3f9c2e1d0aa1b2c3d4e5f60718293a4b5c6d7e8f";
  const at = "2026-12-20T10:00:00.000Z";
  const look = { check: "look", title: "A look", before: "merging" as const, subject: "a6g/b1-x", sha, brief: null, at };
  const words = { ...look, check: "words", before: "approved" as const, subject: "task:9", sha: "hash of the words", at: "2026-12-19T10:00:00.000Z" };
  const built = task("review", { sha, yourChecks: [look] });
  const written = task("proposed", { yourChecks: [words] });
  const all = [built, written, task("approved")];
  assert.deepEqual(
    inbox(all).checks.map(({ task: t, check }) => [t.id, check.check]),
    [
      [written.id, "words"],
      [built.id, "look"],
    ],
    "the longest waiting first"
  );
  assert.equal(waitingCount(all), 2);
  const verdict = { verdict: "pass" as const, of: sha, note: "", by: OPERATOR, at };
  for (const over of [
    { ...built, checks: { look: verdict } },
    { ...built, sha: "another commit" },
    { ...built, status: "building" as const },
    { ...written, status: "approved" as const },
  ])
    assert.equal(waitingCount([over]), 0);
  assert.equal(waitingCount([{ ...built, checks: { look: { ...verdict, of: "the commit before" } } }]), 1);
});
