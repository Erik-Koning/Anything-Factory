// Councils for the tests and the seed (seed.ts): a question a council weighed and couldn't settle, as a6g council close
// raises it, and a decision one settled. Each is made with the factory's own functions (lib/tasks/council.ts) at fixed
// times, so every run draws the same scores. Pure: the unit tests read them too.
import {
  askedBecause,
  arrive,
  closeCouncil,
  confirm,
  type Council,
  giveOpinion,
  openCouncil,
  propose,
  reply,
  settledOn,
} from "../../../lib/tasks/council.ts";
import type { DecisionRecord } from "../../../lib/tasks/decisions.ts";
import type { Task } from "../../../lib/tasks/model.ts";

const COUNCIL_AT = Date.parse("2026-11-20T10:00:00.000Z");
const minute = (n: number): number => COUNCIL_AT + n * 60_000;

// What each seat reasons from there: its first principles, on its own ground.
const RETURNS: Record<string, string> = {
  user: "Most orders are a customer's first, and the doubt at a first order is whether it will fit; postage is what stops a return.",
  operator: "The direction puts a first order ahead of margin, and says nothing of returns; the decisions keep postage out of prices.",
  skeptic: "Nobody has counted how many orders come back; the doubt is at the first order, not the tenth.",
  business: "A return costs about 9 dollars in postage; most orders are over 50 dollars; margin on a small order doesn't cover one.",
  experience: "The returns line is read at checkout, in a second; a rule with a threshold has to be worked out there.",
};

// What each seat reasons from there: its first principles, on its own ground.
const CONFIRMATION: Record<string, string> = {
  experience: "The page is read once, right after paying; one thing can lead it, and the rest is found only if looked for.",
  user: "After paying, people come back to the page to see when the order arrives; support's notes say it's what they ask.",
  skeptic: "A date on the page is a promise; the carrier gives an estimate, not a date.",
};

// What each seat reasons from there: its first principles, on its own ground.
const TOMORROW: Record<string, string> = {
  operator: "The direction puts an order never lost or doubted first; it says many regulars order the evening before.",
  business: "Evening orders are most of the demand; the shop bakes overnight, to what it knows by then.",
  skeptic: "The brief says today and the direction says the evening before; the day an order is for is the one thing a customer can get wrong.",
};

// Five seats on a product question at high stakes: the skeptic adds an option, they split three ways, and after reading
// each other the skeptic moves to (b): three first choices against two, so it's the operator's.
export function splitCouncil(): Council {
  let c = openCouncil(
    {
      headline: "Offer free returns on every order?",
      reason:
        "Returns cost the shop about six dollars a parcel, and what checkout promises is hard to take back once customers have seen it. The brief says nothing about returns.",
      options: ["Free returns on every order", "Free returns on orders over 50 dollars", "No free returns: the customer pays the postage"],
      topic: "product",
      stakes: "high",
      confidence: "low",
      rule: "balanced: high stakes with low confidence is asked",
      agreement: null,
      settles: true,
      by: "planner",
    },
    minute(0)
  );
  c = arrive(c, "user", minute(1));
  c = propose(c, "user", null, minute(2));
  c = propose(c, "operator", null, minute(2));
  c = propose(
    c,
    "skeptic",
    { option: "Free returns on a customer's first order only", why: "the doubt is at the first order; after it people know how the sizes run" },
    minute(3)
  );
  c = propose(c, "business", null, minute(3));
  c = propose(c, "experience", null, minute(4));
  c = giveOpinion(
    c,
    "user",
    {
      from: RETURNS.user,
      given: {
        a: "9 nobody hesitates at checkout, whatever they're buying",
        b: "6 fine for a big basket, but small first orders still stall",
        c: "2 paying to send back a wrong size feels like a penalty",
        d: "5 helps once, then the same doubt comes back on the second order",
      },
      confidence: "high",
      why: "Fit is the reason people abandon a clothes basket. A promise with no conditions is the only one a shopper reads at a glance.",
    },
    minute(5)
  );
  c = giveOpinion(
    c,
    "operator",
    {
      from: RETURNS.operator,
      given: {
        a: "5 generous, but the direction caps what the shop costs to run",
        b: "8 keeps the promise where most of the money is, with a ceiling on the cost",
        c: "3 safe for the books, and against putting the first order first",
        d: "6 follows the first-order principle, but it's a rule to explain",
      },
      confidence: "medium",
      why: "The direction puts a first order ahead of a sign-up and caps running costs. A threshold serves both; nothing recorded says which wins outright.",
    },
    minute(6)
  );
  c = giveOpinion(
    c,
    "skeptic",
    {
      from: RETURNS.skeptic,
      given: {
        a: "3 an open-ended cost nobody has measured yet",
        b: "6 a ceiling, though 50 is a guess until there are orders to read",
        c: "5 the only option that needs no new promise at all",
        d: "8 buys the evidence at the first order, where the doubt is",
      },
      confidence: "medium",
      why: "Nobody knows the return rate yet. The cheapest way to learn it is to pay for returns where trust is lowest, and decide the rest from what comes back.",
    },
    minute(7)
  );
  c = giveOpinion(
    c,
    "business",
    {
      from: RETURNS.business,
      given: {
        a: "3 at six dollars a parcel it eats the margin on small orders",
        b: "8 most orders clear 50 dollars, so few pay and the cost is bounded",
        c: "6 no cost, but the two nearest competitors both offer something",
        d: "5 costs little, and does nothing for the second order",
      },
      confidence: "high",
      why: "The average basket is 72 dollars. A threshold under it covers most customers, lifts basket size, and keeps returns on small orders from costing more than they earn.",
    },
    minute(8)
  );
  c = giveOpinion(
    c,
    "experience",
    {
      from: RETURNS.experience,
      given: {
        a: "8 one line at checkout, no condition to read",
        b: "7 a clear line, with a nudge to add to the basket",
        c: "2 the returns page becomes the place people leave from",
        d: "4 a different promise for each customer is hard to show plainly",
      },
      confidence: "medium",
      why: "Whatever is promised has to fit on the checkout button's line. Rules that differ by customer or by order need a sentence, and sentences aren't read there.",
    },
    minute(9)
  );
  const same = { confidence: undefined, why: "" };
  c = reply(c, "user", null, "The cost is real, but none of the others answers the small first order, which is where people leave.", minute(10));
  c = reply(c, "operator", null, "The business numbers make the threshold stronger, not weaker.", minute(10));
  c = reply(
    c,
    "skeptic",
    {
      ...same,
      given: {
        a: "3 an open-ended cost nobody has measured yet",
        b: "8 the average basket gives the threshold a basis I didn't have",
        c: "5 the only option that needs no new promise at all",
        d: "6 still the cheapest evidence, but harder to show at checkout",
      },
      confidence: "medium",
    },
    "Business's average basket of 72 dollars makes 50 less of a guess, and experience is right that a per-customer rule won't fit the line.",
    minute(11)
  );
  c = reply(c, "business", null, "A first-order-only promise still leaves the second order to argue about.", minute(12));
  c = reply(c, "experience", null, "A threshold reads nearly as plainly; I'd still pick the line with no condition.", minute(13));
  return closeCouncil(
    c,
    {
      recommendation: "most orders are over 50 dollars, so few customers pay and the cost has a ceiling",
      lead: "I'd revisit the threshold after 200 orders.",
      by: "planner",
    },
    minute(14)
  );
}

// The question that council left with the operator, as the close raises it on its task.
// `council`: another council's question, raised the same way (one its seats agreed on and a seat sent up, say).
export function councilQuestion(
  council: Council = splitCouncil(),
  title = "Returns policy",
  body = "What the shop promises about sending an order back, at checkout and on the returns page."
): Partial<Task> & Pick<Task, "title" | "kind" | "status"> {
  const at = council.outcome?.at ?? new Date(minute(14)).toISOString();
  return {
    title,
    kind: "research",
    status: "question",
    body,
    ask: {
      reason: council.reason,
      recommendation: council.outcome?.recommendation ?? "",
      headline: council.headline,
      options: council.options.map((o) => o.text),
      by: "planner",
      at,
      topic: council.topic,
      stakes: council.stakes,
      confidence: council.confidence,
      rule: askedBecause(council),
      agreement: null,
      council: council.id,
    },
    council,
  };
}

// Three seats on a design question at medium stakes, all ranking the same option first: the council settles it.
// `theirs`: the user seat says the question is the operator's whatever the ranking, so it reaches them agreed.
export function agreedCouncil({ theirs }: { theirs?: string } = {}): Council {
  let c = openCouncil(
    {
      headline: "What does the order confirmation say first?",
      reason: "It's the first thing a customer reads after paying, and the two drafts lead with different facts.",
      options: ["When it will arrive", "The order number"],
      topic: "design",
      stakes: "medium",
      confidence: "low",
      rule: "hands-on: medium stakes with low confidence is asked",
      agreement: null,
      settles: true,
      by: "planner",
    },
    minute(0)
  );
  c = arrive(c, "experience", minute(1));
  for (const seat of ["experience", "user", "skeptic"])
    c = propose(c, seat, null, minute(2), seat === "skeptic" ? "The page leads with one thing or the other: there's nothing less to do." : "");
  c = giveOpinion(
    c,
    "experience",
    {
      from: CONFIRMATION.experience,
      given: { a: "9 answers the one question people have after paying", b: "4 a reference nobody reads until something goes wrong" },
      confidence: "high",
      why: "The page has one job: to say the order worked and when it comes. The number belongs under it, small.",
    },
    minute(3)
  );
  c = giveOpinion(
    c,
    "user",
    {
      from: CONFIRMATION.user,
      theirs,
      given: { a: "9 the date is what they came back to check", b: "3 it means nothing to them yet" },
      confidence: "high",
      why: "Support's notes say most messages after an order ask when it arrives.",
    },
    minute(4)
  );
  c = giveOpinion(
    c,
    "skeptic",
    {
      from: CONFIRMATION.skeptic,
      unknown: "whether the carrier's estimate is good enough to show as a date",
      given: { a: "7 right, as long as the date is one the shop can keep", b: "5 never wrong, and never useful" },
      confidence: "medium",
      why: "Leading with a date is a promise. It holds only if the carrier's estimate is shown as an estimate.",
    },
    minute(5)
  );
  return closeCouncil(c, { recommendation: "it answers the one question people have after paying", by: "planner" }, minute(6));
}

// Three seats on a change of scope, as a real council ran it: the skeptic adds an option, two rank it first and the
// business seat another, saying in the debate what would make the first its own choice (a cutoff); every seat is then
// asked whether it takes the option so changed, and all do. The council settles on it with its change. `accept`
// false: the operator seat declines instead, so it's the operator's to decide.
export function amendedCouncil({ accept = true } = {}): Council {
  let c = openCouncil(
    {
      headline: "Let customers order for tomorrow as well as today?",
      reason: "The brief has pickup today only. Regulars order the evening before for the morning rush, and the site can't take that.",
      options: ["Today and tomorrow: order by 8 pm for the next morning", "Today only, as the brief says", "Any day in the next week"],
      topic: "scope",
      stakes: "medium",
      confidence: "low",
      rule: "the agreement always asks about scope",
      agreement: null,
      settles: true,
      by: "planner",
    },
    minute(0)
  );
  c = arrive(c, "operator", minute(1));
  c = propose(
    c,
    "skeptic",
    { option: "Next opening only: after closing, orders are for next morning; no day to pick", why: "All three make the customer choose a day." },
    minute(2)
  );
  for (const seat of ["operator", "business"]) c = propose(c, seat, null, minute(2));
  const scored = (a: string, b: string, cc: string, d: string) => ({ a, b, c: cc, d });
  c = giveOpinion(
    c,
    "operator",
    {
      from: TOMORROW.operator,
      given: scored(
        "7 serves the evening regulars, but a day to pick means orders on the wrong day",
        "2 leaves out the habit the direction names",
        "3 more than anyone asked for",
        "8 nothing to choose, so no wrong-day orders"
      ),
      confidence: "medium",
      why: "The direction puts an order never lost or doubted first, and setting the day by the clock rules out the wrong day.",
    },
    minute(3)
  );
  c = giveOpinion(
    c,
    "business",
    {
      from: TOMORROW.business,
      given: scored(
        "8 the cutoff tells the shop what to bake before the morning",
        "2 turns away the orders regulars most want to place",
        "3 unpaid week-ahead orders risk waste",
        "7 as good, but with no cutoff the bake is harder to plan"
      ),
      confidence: "medium",
      why: "Evening orders are the demand the site exists for; a cutoff lets the shop bake to a list.",
    },
    minute(3)
  );
  c = giveOpinion(
    c,
    "skeptic",
    {
      from: TOMORROW.skeptic,
      given: scored(
        "7 a day choice means some orders land on the wrong day",
        "2 today-only fails the main use",
        "1 nobody has asked for it",
        "8 the evening order just works, with nothing to choose"
      ),
      confidence: "medium",
      why: "Setting the day by the clock gives evening-before ordering without making anyone pick a day.",
    },
    minute(4)
  );
  c = reply(c, "operator", null, "A cutoff is an addition either option can carry, not a reason to make customers pick a day.", minute(5));
  c = reply(c, "business", null, "Without a cutoff the shop can't know what to bake. Give (d) one and it beats (a).", minute(5), {
    wants: { key: "d", change: "next-morning orders closing at a set evening time" },
  });
  c = reply(c, "skeptic", null, "A cutoff doesn't need a day to pick.", minute(6));
  c = confirm(c, "skeptic", { accepts: true, confidence: "medium", text: "A cutoff takes nothing from it: still no day to pick." }, minute(7));
  c = confirm(
    c,
    "business",
    { accepts: true, confidence: "medium", text: "With a cutoff it wins the same orders and gives a fixed bake count." },
    minute(7)
  );
  c = accept
    ? confirm(c, "operator", { accepts: true, confidence: "medium", text: "Still nothing to pick, and staff know the count before the rush." }, minute(8))
    : confirm(c, "operator", { accepts: false, text: "A cutoff is one more thing a regular can get wrong at night." }, minute(8));
  return closeCouncil(c, { recommendation: "nothing to pick, so no order lands on the wrong morning", by: "planner" }, minute(9));
}

// The decision that council settled, as a6g council close records it: flagged, with the council kept whole on it.
export function councilDecision(id: string, council: Council = agreedCouncil()): Omit<DecisionRecord, "version"> {
  const at = new Date().toISOString();
  const winner = council.options.find((o) => o.key === council.outcome?.recommended);
  return {
    id,
    team: "shop",
    question: council.headline,
    options: council.options.map((o) => o.text),
    decision: settledOn(council) || (winner?.text ?? ""),
    because: (council.outcome?.recommendation ?? "").replace(/^\([a-e]\)\s*/, ""),
    topic: council.topic,
    stakes: council.stakes,
    confidence: council.confidence,
    route: "tell",
    rule: `the agreement asks, and the council settled it: ${council.outcome?.why ?? ""}`,
    agreement: null,
    undo: "swap the two lines of the confirmation page",
    tasks: [],
    council: { ...council, outcome: council.outcome ? { ...council.outcome, decision: id } : undefined } as Council,
    by: "planner",
    at,
    review: null,
    notes: [],
    updatedAt: at,
    history: [{ at, by: "planner", what: "settled by the council, and flagged for the operator" }],
  };
}
