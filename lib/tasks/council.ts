// The council: a question the working agreement would bring to the operator is weighed first by a few members, each
// from one seat (a lens: the people who use the product, the operator's intent, the business, engineering, risk, the
// experience, and a skeptic). The planner opens it with the options it sees; each seat may add one it finds missing,
// then scores every option on its own, without reading the others; where they don't agree they read each other once and
// change their scores or hold. The planner leads and consolidates, and the ranking is worked out here, from the seats'
// scores and their weights for the question's topic, so nobody tilts it.
//
// What comes of it is computed, never claimed (Principle 5): where every seat that sat ranked the same option first,
// none of them unsure, the council settles it, and it's recorded in the decision log, flagged for the operator to
// review. Otherwise the question reaches the operator with every option's score and each seat's reasoning. What is
// always the operator's (the direction, a topic their agreement always asks about, anything at all under a hands-on
// agreement) reaches them whatever the council finds: there it only advises. A topic the agreement leaves to the
// council (a change of scope, by default) is always put to one, and settled when it's clear.
//
// Guarded questions lie between: privacy and the team's rules (Article 3), and work only the operator approves, are
// theirs wherever the choice moves what they guard. A council that agrees settles one only when every seat that sat
// also found, on its own, that its first choice moves none of it (Opinion.keeps) or is what a principle the operator
// confirmed says (Opinion.follows, principles.ts), and never on the option that builds work only they approve. So the
// gate reads what the chosen option does, not what the question is about, and it's read last, at the close, with all
// the team has said in front of it.
//
// The operator's level moves two of these lines (agreement.ts leadDecides, releases). From yours-only up, a council
// that didn't agree is decided by the lead planner on its ranking, and flagged (Outcome.led): never a guarded
// question, which is settled by seats that agree or by the operator. At on-its-own nothing is guarded (Council.released
// says what was the operator's and is the team's by their agreement); a direction proposal stays theirs to answer.
//
// A council lives on its task (Task.council), so the web app reads it with the tasks it already reads. Pure: the
// commands (lib/commands/council.ts) write what these functions return, and the web app draws from the same tally.
import { type Agreement, type Grade, GRADES, isGrade, isReserved, releases, settingOf, type Topic } from "./agreement.ts";
import { ASK_LIMITS, headlineRefusal, Refused } from "./model.ts";

export const SEATS = ["user", "operator", "business", "engineering", "risk", "experience", "skeptic"] as const;
export type Seat = (typeof SEATS)[number];
export const isSeat = (value: unknown): value is Seat => typeof value === "string" && (SEATS as readonly string[]).includes(value);

// A seat as people read it, and what its member weighs: compiled into a councillor's rules and shown beside its
// reasoning on the web app.
export const SEAT_NAMES: Record<Seat, string> = {
  user: "The people who use it",
  operator: "The operator's intent",
  business: "The business",
  engineering: "Engineering",
  risk: "Risk",
  experience: "The experience",
  skeptic: "The skeptic",
};
export const SEAT_LENS: Record<Seat, string> = {
  user: "what each option changes for the people who use the product: what they'd see, get, lose or have to learn, and how many of them it reaches",
  operator:
    "what the operator would choose: their direction, their recorded decisions and standing instructions, how they answered questions like it, and the precedent each option sets",
  business:
    "what each option earns, costs to run or risks for the business: revenue, growth, how people would hear of it, the market and what the alternatives already do",
  engineering:
    "what each option costs to build and to keep: the work, what it makes cheaper or harder later, the debt it leaves, and how it's undone if it's wrong",
  risk: "what could go wrong and how badly: security, personal data, the law, money, and anything that can't be taken back once people have it",
  experience: "how each option looks, reads and feels in use: clarity, how it fits the rest of the product, accessibility, and the first impression",
  skeptic:
    "the question itself: whether it needs deciding now, what could be left out or done more simply, the assumption nobody checked, and what each option leads to next",
};

// How each seat reasons from first principles: down to what is true on its own ground (what it checked, what the
// operator wrote, what binds), then up to what a right answer must do, and only then to the options. Never from what's
// usual, from what another product does, or from what the options happen to offer. Compiled into a councillor's rules,
// printed with its brief, and what its opinion's `--from` answers.
export const SEAT_FIRST: Record<Seat, readonly string[]> = {
  user: [
    "Who is the person, exactly, and what are they trying to get done at that moment?",
    "What must be true for them to manage it: what they need to see, know and do, and nothing more?",
    "What does each option add to that or take from it, and for how many of them?",
  ],
  operator: [
    "What did the operator actually write: in the direction, their recorded decisions, the brief, their answers?",
    "Which of the things they said matter most governs here, in the order they gave them?",
    "What would they have to believe for each option to be right, and do their words say they believe it?",
    "Have they already decided this very question (a recorded decision, an answer of theirs)? Only then is overturning it theirs (--theirs). Where the brief is silent or the brief and the direction pull apart, reason from the direction: it says what matters most.",
  ],
  business: [
    "What does this product need in order to go on existing: who it serves, what that's worth to them, what it costs to serve them?",
    "What does each option change in what comes in, what goes out, and what it takes to keep running?",
    "What is the least that gets the value, and what would be paid for and never used?",
  ],
  engineering: [
    "What does the system have to do whatever its design: what must be kept, where it lives, what has to happen in what order?",
    "What is the simplest mechanism that does it, as the code stands now (read it; don't assume it)?",
    "What does each option cost to build, to run and to undo, and what does it make harder afterwards?",
  ],
  risk: [
    "What exactly could happen: name the event, who it happens to, and whether it can be taken back?",
    "What has to hold for each option to be safe, and what follows when it doesn't hold?",
    "If the choice is wrong, which option leaves the least done that can't be undone?",
  ],
  experience: [
    "What does a person perceive and do, step by step, from the moment they arrive?",
    "What is the least they must read, decide and remember to get through it?",
    "Where could they hesitate, err or doubt, and which option takes that moment away rather than explaining it?",
  ],
  skeptic: [
    "What is the problem behind the question, and would it still be there if nothing were done?",
    "What does each option assume that nobody has checked? Name each assumption, and test it against what's known.",
    "Is there a way to make the question go away (do less, do it later, reach the same end more simply) that isn't listed?",
  ],
};

// Who sits for a question, by its topic, in order, each with the weight its scores carry there: the first three are a
// small council, all five a full one. Every list has the seats that know the topic best first, and a skeptic within it,
// so no council is made only of those who'd agree.
const TABLE: Record<Topic, readonly (readonly [Seat, number])[]> = {
  product: [
    ["user", 3],
    ["operator", 2],
    ["skeptic", 2],
    ["business", 2],
    ["experience", 2],
  ],
  scope: [
    ["operator", 3],
    ["business", 2],
    ["skeptic", 2],
    ["user", 2],
    ["engineering", 2],
  ],
  design: [
    ["experience", 3],
    ["user", 3],
    ["skeptic", 1],
    ["operator", 2],
    ["business", 1],
  ],
  technical: [
    ["engineering", 3],
    ["risk", 2],
    ["skeptic", 2],
    ["operator", 2],
    ["business", 1],
  ],
  cost: [
    ["business", 3],
    ["operator", 3],
    ["skeptic", 2],
    ["engineering", 2],
    ["user", 1],
  ],
  security: [
    ["risk", 3],
    ["engineering", 3],
    ["user", 2],
    ["skeptic", 1],
    ["operator", 1],
  ],
  privacy: [
    ["risk", 3],
    ["user", 3],
    ["operator", 2],
    ["skeptic", 1],
    ["engineering", 1],
  ],
  rules: [
    ["operator", 3],
    ["risk", 3],
    ["skeptic", 2],
    ["engineering", 2],
    ["business", 1],
  ],
  // A direction proposal (direction.ts): the operator's intent and the people it serves first, then the business case,
  // a skeptic who argues for keeping on as now, and what could go wrong. It only advises: the direction is theirs.
  direction: [
    ["operator", 3],
    ["user", 3],
    ["skeptic", 2],
    ["business", 2],
    ["risk", 2],
  ],
};
// How many sit, by what a wrong call would cost: a full council only where it would be costly.
export const COUNCIL_SIZE: Record<Grade, number> = { low: 3, medium: 3, high: 5 };

export interface Seated {
  seat: Seat;
  weight: number;
}
export const seatsFor = (topic: Topic, stakes: Grade): Seated[] => TABLE[topic].slice(0, COUNCIL_SIZE[stakes]).map(([seat, weight]) => ({ seat, weight }));

// What keeps a council small, short and finite. Options: five in all, as a question offers the operator (ASK_LIMITS),
// of which the planner brings two to four, so the council has room for one of its own at least; each seat may add one.
// Minutes: how long the first member has to arrive, then each phase from when it opens; a seat that misses one is left
// out of it, and the council goes on. Words: what a seat may write, in characters. And two councils on a task at most.
export const COUNCIL_LIMITS = {
  options: ASK_LIMITS.options,
  // Two or three from the planner, so two seats always have room for one of their own.
  fromPlanner: { min: 2, max: 3 },
  option: ASK_LIMITS.option,
  proposeWhy: 240,
  note: 160,
  why: 600,
  // What a seat reasons from (its first principles), and a line of its own: why there's no option to add, why the
  // question is the operator's whatever the ranking, what it couldn't check, what its first choice keeps as it is.
  ground: 400,
  line: 160,
  reply: 400,
  // The one change a seat names for another option, and its answer in the last round.
  change: 120,
  answer: 240,
  lead: 400,
  conveneMin: 20,
  proposeMin: 12,
  weighMin: 10,
  debateMin: 8,
  confirmMin: 5,
  perTask: 2,
} as const;
// A score: 0 (it would be a mistake) to 10 (plainly right), from the seat's own lens.
export const SCORE = { min: 0, max: 10 } as const;
// How much a seat's scores count by how sure it said it was.
export const SURE: Record<Grade, number> = { low: 0.5, medium: 0.8, high: 1 };
// Options within this many points of the first are still in contention, whoever ranked them first.
export const CONTEND_WITHIN = 10;

export interface Option {
  // "a", "b", …: its place, which never changes once given, so the seats' words about "(b)" stay true.
  key: string;
  text: string;
  by: "planner" | Seat;
  // Why a seat added it: what the planner's options left out.
  why?: string;
  at: string;
}
export interface Opinion {
  seat: Seat;
  at: string;
  // Every option's score, and the reason for it in a line, by key.
  scores: Record<string, number>;
  notes: Record<string, string>;
  confidence: Grade;
  // What it reasons from: what's true on its own ground, before any option (SEAT_FIRST). Opinions from before seats
  // were asked for it have none.
  ground?: string;
  // Its reasoning as a whole, from its lens: how its first choice follows from that.
  why: string;
  // Whatever its ranking, this seat says reasoning can't settle the question for the operator, and why: they've already
  // decided this very question otherwise, or it turns on something only they can supply. One such seat and the council
  // doesn't settle. Rare: not for a question that departs from the brief (a change of scope does), nor for a costly one.
  theirs?: string;
  // The one thing it couldn't check. It doesn't stop a council settling: it's passed on, to be found out.
  unknown?: string;
  // What its first choice rests on, where the question is guarded (Council.guarded). `keeps`: it moves nothing the
  // operator guards, and what stays as it is, in a line. `follows`: it's what a principle the operator confirmed says
  // (principles.ts), by its id. Claims about the option this seat ranks first as it scored it: a seat that changes its
  // scores in the debate makes them again, or they're gone.
  keeps?: string;
  follows?: string;
  // The debate: what it said once it had read the others; whether it held; what it scored before, when it changed;
  // and the one change that would make another option its first choice, when it named one (`wants`).
  reply?: {
    at: string;
    text: string;
    held: boolean;
    before?: { scores: Record<string, number>; confidence: Grade };
    wants?: { key: string; change: string };
  };
  // The last round, held only when the seats said how their gap could be closed (amendmentOf): whether this seat takes
  // the leading option, so changed, as its first choice; how sure it would be of it; and why.
  confirm?: { at: string; accepts: boolean; confidence?: Grade; text: string };
}
// The option the ranking puts first once the debate is over, with the changes named for it by the seats that ranked
// another first.
export interface Amendment {
  key: string;
  changes: { seat: Seat; change: string }[];
}
export type Verdict = "clear" | "contested" | "no-quorum";
export interface Outcome {
  verdict: Verdict;
  // Settled by the council (recorded as a decision, flagged), put to the operator, or moot: the question was no longer
  // the council's to answer when it closed (the operator had answered or decided, or the task had gone), so nothing
  // came of it, and `moot` says why.
  result: "settled" | "asked" | "moot";
  moot?: string;
  // The verdict in words: who ranked what first.
  why: string;
  // The option the consolidated ranking puts first, the lead planner's one reason for it, and anything it adds.
  recommended: string;
  recommendation: string;
  lead?: string;
  // Each option's score, 0 to 100, as it stood when the council closed.
  scores: Record<string, number>;
  // The last round, when there was one: the option as the seats would change it, and who took it so.
  amended?: Amendment & { accepted: Seat[]; declined: Seat[] };
  // The decision record, when the council settled it.
  decision?: string;
  // On a guarded question the seats agreed on and didn't settle: what kept it the operator's.
  held?: string;
  // Settled though the seats didn't agree: the lead planner decided on their ranking, and why it could (the level of
  // the operator's agreement).
  led?: string;
  by: string;
  at: string;
}
export interface Council {
  // "c1", "c2": which council on its task this is.
  id: string;
  n: number;
  headline: string;
  reason: string;
  topic: Topic;
  stakes: Grade;
  confidence: Grade;
  // Whether a clear result settles the question; when not, why it's the operator's whatever the council finds.
  settles: boolean;
  advises?: string;
  // Guarded: the question is the operator's wherever the choice moves what they guard, said here in words. A clear
  // result settles it only where every seat that sat rests its first choice on `keeps` or `follows` (heldWhy), and
  // never on `theirBuild`: the option that builds work only the operator approves, by its letter.
  guarded?: string;
  theirBuild?: string;
  // Released: the question would be the operator's (Article 3, or work only they approve), and under their agreement's
  // last level it's the team's to decide, said here in words. Nothing about it is guarded.
  released?: string;
  // On released work only the operator approves: the option that builds it, by its letter, as the approver marked it.
  // The seats may settle on it, where they agree; the lead never decides it alone (closeCouncil), and only an agreed
  // settlement on it lets the approver approve the task (model.ts settledToBuild).
  releasedBuild?: string;
  // The principle the team reads as settling this question and others like it (Ask.principle): it goes to the operator
  // with the question, for them to confirm.
  principle?: string;
  // The rule that made the question the operator's, and the agreement in force (as an Ask carries them).
  rule: string;
  agreement: string | null;
  seats: Seated[];
  options: Option[];
  // Each seat's turn to add an option: the one it added, or null for none.
  proposals: { seat: Seat; at: string; key: string | null; why?: string }[];
  opinions: Opinion[];
  openedBy: string;
  openedAt: string;
  // When its first member arrived: the phases are timed from here.
  satAt?: string;
  // Opened on a question already with the operator: when that question was put (its ask's time). The council then only
  // advises, and only on that question as it was asked.
  asked?: string;
  // Opened on what the approver sent up (Task.sentUp), by when it was sent.
  sent?: string;
  // What an option does to the task, by its letter, as whoever asked marked it (Ask.builds, Ask.drops): kept only
  // where the council weighs the asker's own options in their order, so a letter still names the option it named.
  // They go with the question when the close raises it, so the operator's answer still moves the task itself.
  builds?: string;
  drops?: string;
  // The council this task had before, and what came of it: kept, so a second one never hides a first that split.
  earlier?: { id: string; result: Outcome["result"]; why: string };
  outcome?: Outcome;
}

const oneLine = (text: string | undefined): string => (text ?? "").replace(/\s+/g, " ").trim();
const keyAt = (index: number): string => String.fromCharCode(97 + index);
const MIN = 60_000;
// Two options that say the same, whatever the case and the punctuation, in any script.
const plain = (text: string): string =>
  text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
const same = (a: string, b: string): boolean => plain(a) === plain(b);

// Whether a clear result may settle a question on `topic`, and when not, why: what Article 3 keeps the operator's, and
// what their agreement always asks about, reach them whatever a council finds. A topic the agreement leaves to the
// council (a change of scope, by default) is always put to one, and a clear result settles it.
// `overturned`: a decision a council settled on this topic that the operator has overturned since they last set the
// agreement (decisions.ts councilOverturned). The council then advises on the topic until they set it again: their
// review is the one measure of whether a settlement was right.
// What Article 3 keeps the operator's is guarded where the choice can be told from what it moves (GUARDED_TOPICS):
// a clear result settles it only where the seats found it moves nothing they guard (closeCouncil). Under a hands-on
// agreement, and for the direction, the council only advises. At the agreement's last level (on-its-own) the operator
// has released all three: the council settles them like any question, and says so (`released`).
export const GUARDED_TOPICS: readonly Topic[] = ["privacy", "rules"];
export const GUARDS =
  "compared with how the product works today and with what the operator has decided: no more about a person is collected, shown, moved or kept; nobody gains access; no check is loosened; nothing is promised to anyone outside the team; no money is spent; and nothing is done that can't be undone";
export function settlesUnder(
  agreement: Agreement,
  topic: Topic,
  overturned: string | null = null
): { settles: boolean; advises?: string; guarded?: string; released?: string } {
  const guarded = isReserved(topic) && GUARDED_TOPICS.includes(topic);
  const own = releases(agreement.level);
  if (isReserved(topic) && !guarded && !own)
    return { settles: false, advises: `${topic} is always the operator's (Article 3): the council advises, and they decide` };
  if (guarded && agreement.level === "hands-on")
    return {
      settles: false,
      advises: `${topic} is the operator's (Article 3), and their agreement is hands-on: the council advises, and they decide`,
    };
  if (overturned)
    return {
      settles: false,
      advises: `the operator overturned ${overturned}, which a council had settled on ${topic}: the council advises on ${topic}, and they decide, until they set it again in their agreement`,
    };
  if (isReserved(topic) && own)
    return {
      settles: true,
      released: `${topic} is the operator's (Article 3), and their agreement is ${agreement.level}: the council decides it for them`,
    };
  if (guarded) return { settles: true, guarded: `${topic} is the operator's wherever a choice moves what they guard (Article 3)` };
  if (settingOf(agreement, topic) === "ask")
    return { settles: false, advises: `the agreement always asks about ${topic}: the council advises, and they decide` };
  return { settles: true };
}

export interface OpenInput {
  headline: string;
  reason: string;
  options: string[];
  topic: Topic;
  stakes: Grade;
  confidence: Grade;
  rule: string;
  agreement: string | null;
  settles: boolean;
  advises?: string | undefined;
  guarded?: string | undefined;
  theirBuild?: string | undefined;
  released?: string | undefined;
  releasedBuild?: string | undefined;
  principle?: string | undefined;
  by: string;
  // The council this task had before, if any.
  before?: Council | null | undefined;
  // Opened on a question already with the operator: when it was put to them. Its options are then the question's own,
  // as many as a question may offer.
  asked?: string | undefined;
  // Opened on what the approver sent up: when it was sent. Its options are the approver's, as many as a question offers.
  sent?: string | undefined;
  // What the asker's options do to the task, where the council weighs those options as they were put.
  builds?: string | undefined;
  drops?: string | undefined;
}

// A council on a question, as the planner opens it. Throws a Refused saying what's wrong with it.
export function openCouncil(input: OpenInput, now = Date.now()): Council {
  const headline = oneLine(input.headline);
  const reason = input.reason.trim();
  if (!headline)
    throw new Refused(
      `lead with the decision, in one line the operator could answer at a glance: --headline "<the outcome to choose, in their words>" (at most ${ASK_LIMITS.headline} characters)`
    );
  const unclear = headlineRefusal(headline, "--reason");
  if (unclear) throw new Refused(unclear);
  if (!reason) throw new Refused("say why it's the operator's to decide, and the detail the council needs: --reason \"…\"");
  const options = input.options.map(oneLine).filter(Boolean);
  const { min } = COUNCIL_LIMITS.fromPlanner;
  // A question already asked brings its own options, up to what a question offers; a new one leaves the council room.
  const max = input.asked || input.sent ? COUNCIL_LIMITS.options : COUNCIL_LIMITS.fromPlanner.max;
  if (options.length < min)
    throw new Refused(
      `a council weighs options: give the ${min} to ${max} you see, as outcomes in a few words: --options "<one outcome> | <another>" (it may add one it finds missing)`
    );
  if (options.length > max)
    throw new Refused(
      `give at most ${max} options, the ones worth choosing between: the council may add what's missing, up to ${COUNCIL_LIMITS.options} in all`
    );
  const long = options.find((o) => o.length > COUNCIL_LIMITS.option);
  if (long)
    throw new Refused(
      `each option is an outcome in a few words, at most ${COUNCIL_LIMITS.option} characters ("${long.slice(0, 40)}…" is ${long.length}): what follows from it goes in --reason`
    );
  const twice = options.find((o, i) => options.some((other, j) => j < i && same(o, other)));
  if (twice) throw new Refused(`"${twice}" is given twice: each option is a different outcome`);
  const before = input.before ?? null;
  if (before && !before.outcome) throw new Refused(`council ${before.id} is still sitting on it: close it first (a6g council close)`);
  const n = (before?.n ?? 0) + 1;
  if (n > COUNCIL_LIMITS.perTask)
    throw new Refused(
      `this task has had ${COUNCIL_LIMITS.perTask} councils, the most one gets: a third wouldn't settle what two couldn't. It's with the operator, or yours to decide and record`
    );
  const seats = seatsFor(input.topic, input.stakes);
  const at = new Date(now).toISOString();
  const principle = oneLine(input.principle);
  if (principle.length > ASK_LIMITS.principle)
    throw new Refused(
      `the principle is ${principle.length} characters: keep it to ${ASK_LIMITS.principle}, one line that would settle this question and others like it`
    );
  return {
    id: `c${n}`,
    n,
    headline,
    reason,
    topic: input.topic,
    stakes: input.stakes,
    confidence: input.confidence,
    settles: input.settles,
    ...(input.advises ? { advises: input.advises } : {}),
    ...(input.settles && input.guarded ? { guarded: input.guarded } : {}),
    ...(input.settles && input.guarded && input.theirBuild ? { theirBuild: input.theirBuild } : {}),
    ...(input.settles && !input.guarded && input.released ? { released: input.released } : {}),
    ...(input.settles && !input.guarded && input.released && input.releasedBuild ? { releasedBuild: input.releasedBuild } : {}),
    ...(principle ? { principle } : {}),
    rule: input.rule,
    agreement: input.agreement,
    seats,
    options: options.map((text, i) => ({ key: keyAt(i), text, by: "planner", at })),
    proposals: [],
    opinions: [],
    openedBy: input.by,
    openedAt: at,
    ...(input.asked ? { asked: input.asked } : {}),
    ...(input.sent ? { sent: input.sent } : {}),
    ...(input.builds ? { builds: input.builds } : {}),
    ...(input.drops ? { drops: input.drops } : {}),
    ...(before?.outcome ? { earlier: { id: before.id, result: before.outcome.result, why: before.outcome.moot ?? before.outcome.why } } : {}),
  };
}

// --- Phases ---------------------------------------------------------------------------------------------------------
// Worked out from the record and the clock, never stored: nothing has to run for a council to move on, and a seat that
// doesn't arrive only shortens it. "proposing": each seat may add an option. "weighing": each scores every option, on
// its own. "debating": only when they didn't agree, each reads the others and changes its scores or holds, once, and
// may name the one change that would make another option its first choice. "confirming": only when every seat that
// didn't rank the leading option first named such a change for it: each seat says, once, whether it takes that option
// so changed. "ready": for the planner to close.
export type Phase = "proposing" | "weighing" | "debating" | "confirming" | "ready" | "closed";
export interface Standing {
  phase: Phase;
  // When the phase ends whoever is missing (ms), or null when it has no end.
  until: number | null;
}

const seatsOf = (c: Council): Seat[] => c.seats.map((s) => s.seat);
const latest = (times: string[]): number => Math.max(...times.map((t) => Date.parse(t)));

// The opinions as first given: before any seat changed its scores in the debate.
const asFirstGiven = (c: Council): Opinion[] =>
  c.opinions.map((o) => (o.reply?.before ? { ...o, scores: o.reply.before.scores, confidence: o.reply.before.confidence } : o));

export function phaseOf(c: Council, now = Date.now()): Standing {
  if (c.outcome) return { phase: "closed", until: null };
  const seats = seatsOf(c);
  if (!c.satAt) {
    // Nobody has arrived: it waits for its first member, and not for ever.
    const by = Date.parse(c.openedAt) + COUNCIL_LIMITS.conveneMin * MIN;
    return now >= by ? { phase: "ready", until: null } : { phase: "proposing", until: by };
  }
  const proposed = seats.every((s) => c.proposals.some((p) => p.seat === s));
  const proposeBy = Date.parse(c.satAt) + COUNCIL_LIMITS.proposeMin * MIN;
  if (!proposed && now < proposeBy) return { phase: "proposing", until: proposeBy };
  const proposalsEnd = proposed ? latest(c.proposals.map((p) => p.at)) : proposeBy;
  const weighed = seats.every((s) => c.opinions.some((o) => o.seat === s));
  const weighBy = proposalsEnd + COUNCIL_LIMITS.weighMin * MIN;
  if (!weighed && now < weighBy) return { phase: "weighing", until: weighBy };
  // They read each other only when they didn't agree (or one of them wasn't sure), and there are opinions to read:
  // judged on what each first gave, so a seat that changes its scores doesn't end the debate for the others.
  const first = tallyOf(c, asFirstGiven(c));
  if (c.opinions.length < 2 || (first.unanimous && !first.unsure.length)) return { phase: "ready", until: null };
  const weighEnd = weighed ? latest(c.opinions.map((o) => o.at)) : weighBy;
  const debateBy = weighEnd + COUNCIL_LIMITS.debateMin * MIN;
  const debated = c.opinions.every((o) => o.reply);
  if (!debated && now < debateBy) return { phase: "debating", until: debateBy };
  // A gap the seats said how to close: each is asked once whether it takes the leading option so changed.
  if (amendmentOf(c)) {
    const debateEnd = debated ? latest(c.opinions.flatMap((o) => (o.reply ? [o.reply.at] : []))) : debateBy;
    const confirmBy = debateEnd + COUNCIL_LIMITS.confirmMin * MIN;
    if (!c.opinions.every((o) => o.confirm) && now < confirmBy) return { phase: "confirming", until: confirmBy };
  }
  return { phase: "ready", until: null };
}

// --- What a seat does ----------------------------------------------------------------------------------------------

function seated(c: Council, seat: string): Seated {
  const found = c.seats.find((s) => s.seat === seat);
  if (!found)
    throw new Refused(
      isSeat(seat)
        ? `the ${seat} seat isn't on this council: ${seatsOf(c).join(", ")} sit for a ${c.topic} question at ${c.stakes} stakes`
        : `say which seat is yours: --seat ${seatsOf(c).join("|")}`
    );
  return found;
}
const clock = (ms: number): string => new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
const notNow = (c: Council, wanted: Phase, now: number): string => {
  const { phase, until } = phaseOf(c, now);
  const WORDS: Record<Phase, string> = {
    proposing: `options are still being added${until ? ` (until ${clock(until)}, or once every seat has had its turn)` : ""}`,
    weighing: `the options are settled, and each seat is scoring them${until ? ` (until ${clock(until)})` : ""}`,
    debating: `the seats are reading each other's reasoning${until ? ` (until ${clock(until)})` : ""}`,
    confirming: `each seat is saying whether it takes the leading option as the others would change it${until ? ` (until ${clock(until)})` : ""}`,
    ready: "the council has finished, and waits for the planner to close it",
    closed: "the council is closed",
  };
  const NEEDS: Record<Phase, string> = {
    proposing: "an option is added while the council is proposing",
    weighing: "scores are given once the options are settled",
    debating: "a seat changes its scores, or holds, while the council is debating",
    confirming:
      "a seat answers the last question only when the council asks one: after a debate in which every seat that differed named a change for the option that leads",
    ready: "",
    closed: "",
  };
  return `${NEEDS[wanted]}; now ${WORDS[phase]}`;
};

// The council with its first member arrived (the phases are timed from then), as a seat reads its brief.
export function arrive(c: Council, seat: string, now = Date.now()): Council {
  seated(c, seat);
  // One that waited out its time for a first member has finished: a late arrival doesn't start it again.
  return c.satAt || c.outcome || phaseOf(c, now).phase !== "proposing" ? c : { ...c, satAt: new Date(now).toISOString() };
}

// A seat's turn to add an option the others left out: one, or none (`added` null).
// `noneWhy`: with none to add, why there's none. The skeptic's seat owes it: its turn is where a missing option is
// looked for, and the result can be no better than the options on the table.
export function propose(c: Council, seat: string, added: { option: string; why: string } | null, now = Date.now(), noneWhy = ""): Council {
  const { seat: mine } = seated(c, seat);
  // Whatever the clock here says (a team's machines may differ by a little): once a seat has scored, the options stand.
  if (phaseOf(c, now).phase !== "proposing" || c.opinions.length) throw new Refused(notNow(c, "proposing", now));
  if (c.proposals.some((p) => p.seat === mine)) throw new Refused(`the ${mine} seat has had its turn: each seat adds one option at most`);
  const at = new Date(now).toISOString();
  const arrived = c.satAt ? c : { ...c, satAt: at };
  if (!added) {
    const reason = oneLine(noneWhy);
    if (mine === "skeptic" && !reason)
      throw new Refused(
        'the skeptic\'s turn at the options is where a missing one is found: add it (--option "…" --why "…"), or say in a line why there is none: --none --why "<why nothing smaller, later or simpler would do>"'
      );
    if (reason.length > COUNCIL_LIMITS.line) throw new Refused(`keep --why to ${COUNCIL_LIMITS.line} characters (it's ${reason.length}): one line`);
    return { ...arrived, proposals: [...c.proposals, { seat: mine, at, key: null, ...(reason ? { why: reason } : {}) }] };
  }
  const text = oneLine(added.option);
  const why = oneLine(added.why);
  if (!text) throw new Refused('say the option, as an outcome in a few words: --option "…" (or --none when nothing is missing)');
  if (text.length > COUNCIL_LIMITS.option)
    throw new Refused(
      `an option is an outcome in a few words, at most ${COUNCIL_LIMITS.option} characters (this is ${text.length}): the rest goes in --why`
    );
  if (!why) throw new Refused('say what the options so far leave out, that this one answers: --why "…"');
  if (why.length > COUNCIL_LIMITS.proposeWhy) throw new Refused(`keep --why to ${COUNCIL_LIMITS.proposeWhy} characters: the one thing the others miss`);
  const taken = c.options.find((o) => same(o.text, text));
  if (taken) throw new Refused(`(${taken.key}) "${taken.text}" is that option already: weigh it, or add one that differs in what people get`);
  if (c.options.length >= COUNCIL_LIMITS.options)
    throw new Refused(
      `the council already weighs ${COUNCIL_LIMITS.options} options, the most a question offers: weigh those (a6g council propose … --none), and say what's missing in your reasoning`
    );
  const key = keyAt(c.options.length);
  return {
    ...arrived,
    options: [...c.options, { key, text, by: mine, why, at }],
    proposals: [...c.proposals, { seat: mine, at, key }],
  };
}

export interface OpinionInput {
  // By option key: "7 fast, but it shows emails to other members" (the score, then the reason in a line).
  given: Record<string, string>;
  confidence: string | undefined;
  why: string;
  // What it reasons from, before any option (its first principles); that the question is the operator's, and why; the
  // one thing it couldn't check.
  from?: string | undefined;
  theirs?: string | undefined;
  unknown?: string | undefined;
  // What its first choice rests on, on a guarded question: that it moves nothing the operator guards (what stays as it
  // is, in a line), or the principle of theirs it follows, by its id.
  keeps?: string | undefined;
  follows?: string | undefined;
}
// What a seat's first choice rests on, read. `known`: the principles in force, by id, when the caller has them.
function claims(input: Pick<OpinionInput, "keeps" | "follows">, known: readonly string[] | null): Pick<Opinion, "keeps" | "follows"> {
  const keeps = oneLine(input.keeps);
  if (keeps.length > COUNCIL_LIMITS.line) throw new Refused(`keep --keeps to ${COUNCIL_LIMITS.line} characters (it's ${keeps.length}): one line`);
  // A finding, not a tick: what stays as it is. "n/a", "none" or "unsure" would otherwise count as one.
  if (keeps && keeps.split(" ").length < 3)
    throw new Refused(
      `--keeps says what stays as it is, in a line you checked ("the same staff read it as today, and nothing new is kept"); "${keeps}" doesn't. Where you can't say what, leave --keeps out: the question then goes to the operator, which is what guarded means`
    );
  const follows = oneLine(input.follows).toLowerCase();
  if (follows && !/^p\d+$/.test(follows))
    throw new Refused(`--follows names a principle the operator confirmed, by its id (p and a number, as your brief lists them); "${follows}" isn't one`);
  if (follows && known && !known.includes(follows))
    throw new Refused(
      `${follows} isn't a principle in force${known.length ? ` (in force: ${known.join(", ")})` : ": the operator has confirmed none"}. Rest your choice on one only where it plainly says so; otherwise leave --follows out`
    );
  return { ...(keeps ? { keeps } : {}), ...(follows ? { follows } : {}) };
}
// A seat's ground and its two lines, read. An opinion says what it reasons from; an answer in the debate keeps what
// the opinion said.
function beside(input: Pick<OpinionInput, "from" | "theirs" | "unknown">, command: "opinion" | "revise"): Pick<Opinion, "ground" | "theirs" | "unknown"> {
  const ground = (input.from ?? "").trim();
  if (command === "opinion" && !ground)
    throw new Refused(
      'say what you reason from, before any option: --from "<what is true on your seat\'s ground: what you checked, what the operator wrote, what binds>". First principles: not what is usual, and not what another product does. Then --why says how your first choice follows from it'
    );
  if (ground.length > COUNCIL_LIMITS.ground)
    throw new Refused(`keep --from to ${COUNCIL_LIMITS.ground} characters (it's ${ground.length}): the few things your reasoning stands on`);
  const line = (text: string | undefined, flag: string): string => {
    const said = oneLine(text);
    if (said.length > COUNCIL_LIMITS.line) throw new Refused(`keep --${flag} to ${COUNCIL_LIMITS.line} characters (it's ${said.length}): one line`);
    return said;
  };
  const theirs = line(input.theirs, "theirs");
  const unknown = line(input.unknown, "unknown");
  return { ...(ground ? { ground } : {}), ...(theirs ? { theirs } : {}), ...(unknown ? { unknown } : {}) };
}
// A seat's scores as it gave them, read: every option scored, one of them highest.
function scored(c: Council, { given, confidence, why }: OpinionInput, command: string): Pick<Opinion, "scores" | "notes" | "confidence" | "why"> {
  const example = c.options.map((o) => `--${o.key} "<${SCORE.min} to ${SCORE.max}> <why, in a line>"`).join(" ");
  const scores: Record<string, number> = {};
  const notes: Record<string, string> = {};
  const unknown = Object.keys(given).find((key) => !c.options.some((o) => o.key === key));
  if (unknown) throw new Refused(`there's no option (${unknown}): the council weighs ${c.options.map((o) => `(${o.key})`).join(", ")}`);
  for (const option of c.options) {
    const said = oneLine(given[option.key]);
    // A whole number, then the reason: "7 why", "7/10: why". Never part of one ("7.5", "100").
    const match = /^(\d{1,2})(?![\d]|[.,]\d)(?:\s*\/\s*10\b)?[\s:,.;—-]*(.*)$/.exec(said);
    const score = match ? Number(match[1]) : Number.NaN;
    if (!match || score < SCORE.min || score > SCORE.max)
      throw new Refused(
        `score every option with a whole number, ${SCORE.min} (it would be a mistake) to ${SCORE.max} (plainly right), each with its reason in a line: a6g council ${command} ${example}${said ? ` ("${said.slice(0, 30)}" for (${option.key}) starts with no such score)` : ` ((${option.key}) has none)`}`
      );
    const note = (match[2] ?? "").trim();
    if (!note)
      throw new Refused(`say why (${option.key}) gets ${score}, in a line after the score: --${option.key} "${score} <the reason, from your seat>"`);
    if (note.length > COUNCIL_LIMITS.note)
      throw new Refused(`keep the reason for (${option.key}) to ${COUNCIL_LIMITS.note} characters (it's ${note.length}): the rest goes in --why`);
    scores[option.key] = score;
    notes[option.key] = note;
  }
  const top = Math.max(...Object.values(scores));
  const firsts = c.options.filter((o) => scores[o.key] === top);
  if (firsts.length > 1)
    throw new Refused(
      `give one option your highest score: ${firsts.map((o) => `(${o.key})`).join(" and ")} both have ${top}, and the council needs to know which you'd choose`
    );
  if (!isGrade(confidence))
    throw new Refused(`say how sure you are of your first choice, from your seat: --confidence ${GRADES.join("|")} (low: you could be argued out of it)`);
  const reasoning = why.trim();
  if (!reasoning) throw new Refused('give your reasoning as a whole, from your seat: --why "…" (what decides it, and what you checked)');
  if (reasoning.length > COUNCIL_LIMITS.why)
    throw new Refused(`keep --why to ${COUNCIL_LIMITS.why} characters (it's ${reasoning.length}): what decides it, not everything you read`);
  return { scores, notes, confidence, why: reasoning };
}

// A seat's opinion: its score for every option, on its own. One each; the debate is where it may change.
// `known`: the principles in force, by id, so a seat can't rest its choice on one that isn't (null: not checked here).
export function giveOpinion(c: Council, seat: string, input: OpinionInput, now = Date.now(), known: readonly string[] | null = null): Council {
  const { seat: mine } = seated(c, seat);
  if (phaseOf(c, now).phase !== "weighing") throw new Refused(notNow(c, "weighing", now));
  if (c.opinions.some((o) => o.seat === mine))
    throw new Refused(`the ${mine} seat has given its opinion: it changes only in the debate, if there is one (a6g council wait)`);
  return {
    ...c,
    opinions: [
      ...c.opinions,
      { seat: mine, at: new Date(now).toISOString(), ...scored(c, input, "opinion"), ...beside(input, "opinion"), ...claims(input, known) },
    ],
  };
}

// In the debate a seat that gave an opinion answers the others once: new scores (`input`), or it holds (null), and why.
// `wants`: the one change that would make another option its first choice, when there is one. `theirs`: having read
// the others, it says the question is the operator's (a seat that said so before still does: it isn't taken back).
export function reply(
  c: Council,
  seat: string,
  input: OpinionInput | null,
  text: string,
  now = Date.now(),
  {
    wants = null,
    theirs = "",
    known = null,
  }: { wants?: { key: string; change: string } | null; theirs?: string | undefined; known?: readonly string[] | null } = {}
): Council {
  const { seat: mine } = seated(c, seat);
  if (phaseOf(c, now).phase !== "debating") throw new Refused(notNow(c, "debating", now));
  const own = c.opinions.find((o) => o.seat === mine);
  if (!own) throw new Refused(`the ${mine} seat gave no opinion in time, so it has none to change: the council goes on without it`);
  if (own.reply) throw new Refused(`the ${mine} seat has answered the others already: one reply each, so a council ends`);
  const said = text.trim();
  if (!said)
    throw new Refused(
      input
        ? 'say what changed your mind: --why "<whose point, and what it showed you>"'
        : 'say why you hold, having read the others: --why "<what their reasoning leaves standing>"'
    );
  if (said.length > COUNCIL_LIMITS.reply)
    throw new Refused(`keep it to ${COUNCIL_LIMITS.reply} characters (it's ${said.length}): one reply, to the point`);
  const at = new Date(now).toISOString();
  const next = input ? scored(c, { ...input, why: own.why }, "revise") : null;
  // A change is for an option the seat doesn't rank first: said of its own first choice, it would be a new option.
  // It's read after "with": "…, with: orders closing at 8 pm".
  const wanted = wants
    ? {
        key: wants.key.toLowerCase(),
        change: oneLine(wants.change)
          .replace(/^(?:with|and|plus|but)\s+/i, "")
          .replace(/[.;,]+$/, ""),
      }
    : null;
  if (wanted) {
    const option = c.options.find((o) => o.key === wanted.key);
    if (!option) throw new Refused(`there's no option (${wanted.key}): the council weighs ${c.options.map((o) => `(${o.key})`).join(", ")}`);
    if (!wanted.change)
      throw new Refused(`say the one change that would make (${option.key}) your first choice, in a line: --if-${option.key} "<the change>"`);
    if (wanted.change.length > COUNCIL_LIMITS.change)
      throw new Refused(`keep the change to ${COUNCIL_LIMITS.change} characters (it's ${wanted.change.length}): one change, not another option`);
    if (firstOf({ ...own, ...(next ? { scores: next.scores } : {}) }) === option.key)
      throw new Refused(
        `(${option.key}) is your first choice as it stands: --if-<letter> names a change to an option that isn't, which would make it your first choice`
      );
  }
  const answer = { at, text: said, ...(wanted ? { wants: wanted } : {}) };
  const sent = beside({ theirs: theirs || input?.theirs }, "revise").theirs ?? own.theirs;
  const up = sent ? { theirs: sent } : {};
  if (!next) return { ...c, opinions: c.opinions.map((o) => (o.seat === mine ? { ...o, ...up, reply: { ...answer, held: true } } : o)) };
  // What the first choice rests on was said of the scores it had: with new ones it's said again, or it's gone.
  const rests = claims(input ?? {}, known);
  const bare = (o: Opinion): Opinion => {
    const without = { ...o };
    delete without.keeps;
    delete without.follows;
    return without;
  };
  return {
    ...c,
    opinions: c.opinions.map((o) =>
      o.seat === mine
        ? {
            ...bare(o),
            ...up,
            ...rests,
            scores: next.scores,
            notes: next.notes,
            confidence: next.confidence,
            reply: { ...answer, held: false, before: { scores: o.scores, confidence: o.confidence } },
          }
        : o
    ),
  };
}

// The last round: a seat says whether it takes the leading option, changed as the others asked, as its first choice.
export function confirm(
  c: Council,
  seat: string,
  { accepts, confidence, text }: { accepts: boolean; confidence?: string | undefined; text: string },
  now = Date.now()
): Council {
  const { seat: mine } = seated(c, seat);
  if (phaseOf(c, now).phase !== "confirming") throw new Refused(notNow(c, "confirming", now));
  const own = c.opinions.find((o) => o.seat === mine);
  if (!own) throw new Refused(`the ${mine} seat gave no opinion in time, so it isn't asked: the council goes on without it`);
  if (own.confirm) throw new Refused(`the ${mine} seat has answered already: one answer each, so a council ends`);
  const said = text.trim();
  if (!said)
    throw new Refused(
      accepts
        ? 'say why it would be your first choice so changed, from your seat: --why "…"'
        : 'say what the change leaves wrong, or makes worse, from your seat: --why "…"'
    );
  if (said.length > COUNCIL_LIMITS.answer)
    throw new Refused(`keep it to ${COUNCIL_LIMITS.answer} characters (it's ${said.length}): one answer, to the point`);
  if (accepts && !isGrade(confidence))
    throw new Refused(
      `say how sure you'd be of it as your first choice, from your seat: --confidence ${GRADES.join("|")} (low: you could be argued out of it)`
    );
  const at = new Date(now).toISOString();
  const answer = { at, accepts, ...(accepts && isGrade(confidence) ? { confidence } : {}), text: said };
  return { ...c, opinions: c.opinions.map((o) => (o.seat === mine ? { ...o, confirm: answer } : o)) };
}

// --- The ranking ---------------------------------------------------------------------------------------------------

export interface Ranked {
  key: string;
  text: string;
  by: Option["by"];
  // 0 to 100: the seats' scores for it, each weighted by its seat's weight for the topic and by how sure it was.
  score: number;
  // The seats that ranked it first.
  firsts: Seat[];
  // Still worth choosing between: some seat's first choice, or within CONTEND_WITHIN points of the first.
  contender: boolean;
}
export interface Tally {
  // In the council's own order, (a) first; `ranked` is their keys from the highest score down.
  options: Ranked[];
  ranked: string[];
  voters: Seat[];
  quorum: number;
  unanimous: boolean;
  // The seats that weren't sure of their own first choice.
  unsure: Seat[];
  // The two at the top can't be told apart: the same score, and as many seats' first choice.
  tie: boolean;
  verdict: Verdict;
  // The first option of the ranking, or null when nobody gave an opinion.
  winner: string | null;
  why: string;
  // The last round, when the seats said how their gap could be closed: the leading option as they'd change it, and
  // who took it so. The verdict and its words count it.
  amended?: Amendment & { accepted: Seat[]; declined: Seat[] };
  // The seats that said the question is the operator's to decide whatever the ranking, each with its reason: with one,
  // the council doesn't settle. And what each seat couldn't check, to be found out.
  theirs: { seat: Seat; why: string }[];
  unknowns: { seat: Seat; what: string }[];
}

// How many seats make a council: all of a small one, and all but one of a full one.
export const quorumOf = (seats: number): number => (seats <= 3 ? seats : seats - 1);
export const firstOf = (o: Opinion): string => Object.entries(o.scores).reduce((best, entry) => (entry[1] > best[1] ? entry : best))[0];
const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? "" : "s"}`;

function tallyOf(c: Council, opinions: Opinion[]): Tally {
  const weightOf = (seat: Seat): number => c.seats.find((s) => s.seat === seat)?.weight ?? 1;
  const pull = (o: Opinion): number => weightOf(o.seat) * SURE[o.confidence];
  const total = opinions.reduce((sum, o) => sum + pull(o), 0);
  const firsts = new Map(opinions.map((o) => [o.seat, firstOf(o)]));
  const scores = c.options.map((option) => ({
    key: option.key,
    text: option.text,
    by: option.by,
    score: total ? Math.round((10 * opinions.reduce((sum, o) => sum + pull(o) * (o.scores[option.key] ?? 0), 0)) / total) : 0,
    firsts: opinions.filter((o) => firsts.get(o.seat) === option.key).map((o) => o.seat),
  }));
  const order = [...scores].sort((a, b) => b.score - a.score || b.firsts.length - a.firsts.length || a.key.localeCompare(b.key));
  const top = order[0];
  const second = order[1];
  const voters = opinions.map((o) => o.seat);
  const quorum = quorumOf(c.seats.length);
  const unanimous = voters.length > 0 && scores.some((s) => s.firsts.length === voters.length);
  const unsure = opinions.filter((o) => o.confidence === "low").map((o) => o.seat);
  // Every seat ranks one option first while another is close behind on the scores: said with the result, so whoever
  // reviews it sees it was close. It doesn't stop a council settling: the operator has it decide where its seats
  // agree, and in the trials a stable, unanimous answer was sent up one time in four for a point's difference.
  const near = unanimous && top ? order.slice(1).filter((s) => top.score - s.score <= CONTEND_WITHIN) : [];
  const verdict: Verdict = voters.length < quorum ? "no-quorum" : unanimous && !unsure.length ? "clear" : "contested";
  const theirs = opinions.flatMap((o) => (o.theirs ? [{ seat: o.seat, why: o.theirs }] : []));
  const sentUp = theirs.length
    ? `; the ${theirs.map((t) => t.seat).join(" and ")} seat${theirs.length === 1 ? "" : "s"} asked that the operator decide (${theirs.map((t) => t.why).join("; ")})`
    : "";
  const split = order
    .filter((s) => s.firsts.length)
    .map((s) => `${plural(s.firsts.length, "seat")} (${s.firsts.join(", ")}) ranked (${s.key}) first`)
    .join("; ");
  const why = `${
    verdict === "no-quorum"
      ? `${voters.length ? `only ${voters.length}` : "none"} of the ${c.seats.length} seats gave an opinion, and ${quorum} make a council${split ? `: ${split}` : ""}`
      : verdict === "clear"
        ? `every seat that sat (${voters.length} of ${c.seats.length}) ranked (${top?.key}) first, and none was unsure of it${
            near[0] && top ? `; (${near[0].key}) was close behind, ${top.score} to ${near[0].score}` : ""
          }`
        : unanimous
          ? `every seat ranked (${top?.key}) first, but ${unsure.join(" and ")} ${unsure.length === 1 ? "wasn't" : "weren't"} sure of it`
          : split
  }${sentUp}`;
  return {
    options: scores.map((s) => ({
      ...s,
      contender: opinions.length > 0 && (s.firsts.length > 0 || (top !== undefined && top.score - s.score <= CONTEND_WITHIN)),
    })),
    ranked: order.map((s) => s.key),
    voters,
    quorum,
    unanimous,
    unsure,
    tie: Boolean(top && second && top.score === second.score && top.firsts.length === second.firsts.length && opinions.length > 0),
    verdict,
    winner: opinions.length ? (top?.key ?? null) : null,
    why,
    theirs,
    unknowns: opinions.flatMap((o) => (o.unknown ? [{ seat: o.seat, what: o.unknown }] : [])),
  };
}
// A gap the seats said how to close: the ranking has a first (no tie), enough sat, they don't all rank it first, and
// every seat that ranks another first named a change that would make it their first choice. Null otherwise.
function amendmentFrom(c: Council, base: Tally): Amendment | null {
  if (!base.winner || base.tie || base.unanimous || base.voters.length < base.quorum || base.theirs.length) return null;
  const apart = c.opinions.filter((o) => firstOf(o) !== base.winner);
  if (!apart.length || !apart.every((o) => o.reply?.wants?.key === base.winner)) return null;
  return { key: base.winner, changes: apart.map((o) => ({ seat: o.seat, change: o.reply?.wants?.change ?? "" })) };
}
export const amendmentOf = (c: Council): Amendment | null => amendmentFrom(c, tallyOf(c, c.opinions));
const quoted = (changes: Amendment["changes"]): string => changes.map((x) => `“${x.change}”`).join(" and ");
const list = (seats: Seat[]): string => seats.join(", ");
const askedFor = (changes: Amendment["changes"]): string =>
  `asked for by the ${changes.map((x) => x.seat).join(" and ")} seat${changes.length === 1 ? "" : "s"}`;

// The ranking as the opinions stand now (after the debate, once there's been one), and, where a last round was held,
// what came of it: clear when every seat that sat took the leading option so changed, none of them unsure of it.
export function tally(c: Council): Tally {
  const base = tallyOf(c, c.opinions);
  const amended = amendmentFrom(c, base);
  // Counted once the question has been put: every seat has answered the others, or one has answered it.
  if (!amended || !(c.opinions.every((o) => o.reply) || c.opinions.some((o) => o.confirm))) return base;
  const accepted = c.opinions.filter((o) => o.confirm?.accepts).map((o) => o.seat);
  const declined = c.opinions.filter((o) => o.confirm && !o.confirm.accepts).map((o) => o.seat);
  const silent = c.opinions.filter((o) => !o.confirm).map((o) => o.seat);
  const unsure = c.opinions.filter((o) => o.confirm?.accepts && o.confirm.confidence === "low").map((o) => o.seat);
  const all = accepted.length === base.voters.length;
  const verdict: Verdict = all && !unsure.length ? "clear" : "contested";
  const asked = `asked whether they'd take (${amended.key}) with ${quoted(amended.changes)}`;
  const why =
    verdict === "clear"
      ? `every seat that sat (${base.voters.length} of ${c.seats.length}) took (${amended.key}) as its first choice with ${quoted(amended.changes)} (${askedFor(amended.changes)}), and none was unsure of it`
      : `${base.why}; ${asked}: ${[
          accepted.length ? `${list(accepted)} would` : "",
          unsure.length ? `${list(unsure)} unsure of it` : "",
          declined.length ? `${list(declined)} wouldn't` : "",
          silent.length ? `${list(silent)} didn't answer` : "",
        ]
          .filter(Boolean)
          .join("; ")}`;
  return {
    ...base,
    verdict,
    unsure: verdict === "clear" ? [] : [...new Set([...base.unsure, ...unsure])],
    why,
    amended: { ...amended, accepted, declined },
  };
}

// The seats a phase still waits for: a turn at the options, an opinion, or an answer to the others.
const waitingFor = (c: Council, phase: Phase): Seat[] =>
  phase === "proposing"
    ? seatsOf(c).filter((s) => !c.proposals.some((p) => p.seat === s))
    : phase === "weighing"
      ? seatsOf(c).filter((s) => !c.opinions.some((o) => o.seat === s))
      : phase === "debating"
        ? c.opinions.filter((o) => !o.reply).map((o) => o.seat)
        : phase === "confirming"
          ? c.opinions.filter((o) => !o.confirm).map((o) => o.seat)
          : [];

// --- Closing ----------------------------------------------------------------------------------------------------------

// A seat's first choice rests on something that lets a guarded question be settled: it keeps what the operator guards
// as it is, or follows a principle of theirs that's in force.
const restsOn = (o: Opinion, winner: string, inForce: readonly string[]): boolean =>
  firstOf(o) === winner && (Boolean(o.keeps) || (o.follows !== undefined && inForce.includes(o.follows)));

// Why a guarded question stays the operator's though its council agreed, or null when that agreement settles it (and
// for a question that isn't guarded). `inForce`: the principles in force as the council closes, by id.
export function heldWhy(c: Council, counted: Pick<Tally, "winner" | "amended">, inForce: readonly string[] = []): string | null {
  const winner = counted.winner;
  if (!c.guarded || !winner) return null;
  if (c.theirBuild === winner) return `(${winner}) builds work only the operator approves`;
  // On work only the operator approves, which options build it is the approver's word (theirBuild). An option a seat
  // added carries no such word: it may be the same work in another shape.
  const chosen = c.options.find((o) => o.key === winner);
  if (c.theirBuild && chosen && chosen.by !== "planner")
    return `(${winner}) was added by the ${chosen.by} seat, and on work only the operator approves the council settles only a choice the approver put that doesn't build it`;
  // The last round changed the option after the seats had said what it keeps: nobody weighed it as changed.
  if (counted.amended) return `the seats took (${winner}) only as changed in the last round, and none weighed the change against what the operator guards`;
  const without = c.opinions.filter((o) => !restsOn(o, winner, inForce)).map((o) => o.seat);
  if (!without.length) return null;
  const named = without.length > 2 ? `${without.slice(0, -1).join(", ")} and ${without.at(-1)}` : without.join(" and ");
  return `the ${named} seat${without.length === 1 ? "" : "s"} didn't find that (${winner}) keeps what the operator guards as it is, or follows a principle of theirs`;
}

// The lead planner closes a council that has finished: the result is worked out from the seats' scores, and the planner
// gives the one reason for the option the ranking puts first (and may add a line of its own, shown as its own). Throws
// a Refused while seats are still at work, or when the reason is for another option.
// `inForce`: the principles in force now, by id, which a guarded question's seats may rest on.
// `unclear`: where the seats didn't agree, why the lead may decide on their ranking all the same (the level of the
// operator's agreement, in words); null, and such a question is the operator's. `whatever`: at the agreement's last
// level, also where a seat said the question is the operator's, or fewer than half the seats weighed it at all.
export function closeCouncil(
  c: Council,
  {
    recommendation,
    lead = "",
    by,
    inForce = [],
    unclear = null,
    whatever = false,
  }: { recommendation: string; lead?: string; by: string; inForce?: readonly string[]; unclear?: string | null; whatever?: boolean },
  now = Date.now()
): Council {
  if (c.outcome) throw new Refused(`council ${c.id} is closed already (${c.outcome.result}: ${c.outcome.why})`);
  const { phase, until } = phaseOf(c, now);
  if (phase !== "ready") {
    const out = waitingFor(c, phase);
    throw new Refused(
      `the council is still ${phase}${out.length ? `: ${out.join(", ")} ${out.length === 1 ? "has" : "have"} yet to ${phase === "proposing" ? "have a turn" : phase === "weighing" ? "give an opinion" : phase === "debating" ? "answer the others" : "answer the last question"}` : ""}. Close it once they have${until ? `, or after ${clock(until)}, when it goes on without them` : ""}`
    );
  }
  const counted = tally(c);
  const named = /^\(?([a-e])\)\s*/i.exec(oneLine(recommendation));
  const picked = named?.[1]?.toLowerCase();
  // Nobody gave an opinion: there's no ranking to follow, so the lead names the option it would choose, as any
  // question's recommendation does. Otherwise the reason is for the ranking's first, and no other.
  if (!counted.winner && (!picked || !c.options.some((o) => o.key === picked)))
    throw new Refused(
      `no seat gave an opinion, so there's no ranking to follow: start the recommendation with the option you'd choose, (a) to (${c.options.at(-1)?.key}): --recommend "(a) <the one reason>"`
    );
  // A tie has no first: where the lead decides whatever the seats found (the agreement's last level), it names which of
  // the options tied at the top it decides on; everywhere else a tie is the operator's, and is raised on the ranking.
  const top = counted.options.find((o) => o.key === counted.winner);
  const tied = counted.tie && top ? counted.options.filter((o) => o.score === top.score && o.firsts.length === top.firsts.length).map((o) => o.key) : [];
  const breaks = tied.length > 1 && whatever && Boolean(unclear) && c.settles && !c.guarded;
  if (breaks && (!picked || !tied.includes(picked)))
    throw new Refused(
      `the council's ranking is a tie between ${tied.map((key) => `(${key})`).join(" and ")}, and under the operator's agreement it's yours to decide: start the recommendation with the one you decide on: --recommend "(${tied[0]}) <the one reason>"`
    );
  const winner = breaks && picked ? picked : (counted.winner ?? picked ?? "a");
  if (picked && picked !== winner)
    throw new Refused(
      `the council's ranking puts (${winner}) first${counted.tie ? ", in a tie" : ""}: --recommend gives the one reason for it. Where you'd choose otherwise, say so in --lead "…", which the operator reads as yours`
    );
  const reason = oneLine(recommendation).slice(named ? named[0].length : 0);
  if (!reason)
    throw new Refused(
      `give the one reason for (${winner}), the option the council's ranking puts first, in a line: --recommend "<the reason that decides it>" (it's what the operator reads beside it)`
    );
  const line = `(${winner}) ${reason}`;
  if (line.length > ASK_LIMITS.recommendation)
    throw new Refused(`the recommendation is ${line.length} characters: keep it to ${ASK_LIMITS.recommendation}, the one reason that decides it`);
  const own = lead.trim();
  if (own.length > COUNCIL_LIMITS.lead) throw new Refused(`keep --lead to ${COUNCIL_LIMITS.lead} characters`);
  // Whatever a wrong call would cost: a council that agrees, each seat from its own first principles, decides. Unless
  // a seat said the question is the operator's, or it's guarded and the seats didn't all find the choice moves nothing.
  const agreed = counted.verdict === "clear" && c.settles && !counted.theirs.length;
  const held = agreed ? heldWhy(c, counted, inForce) : null;
  // Where the seats didn't agree, the lead decides on their ranking only where the operator's agreement says so, and
  // never a guarded question: what they guard is settled by seats that agree, or by them. A ranking is one at least
  // half the seats made; and a seat that says the question is the operator's is heard. Both until the last level,
  // where the operator has said nothing is to come back to them (`whatever`).
  // A tie isn't a ranking either.
  const weighed = counted.voters.length >= Math.ceil(c.seats.length / 2) && !counted.theirs.length && !counted.tie;
  const leads = !agreed && c.settles && !c.guarded && unclear && (weighed || whatever) ? unclear : null;
  // Building work only the operator approves is never the lead's to decide, at any level: the planner made the
  // proposal, and the seats agreeing on it is the one thing that stands in for the operator's yes.
  const unbuilt =
    leads && c.releasedBuild === winner
      ? `the seats didn't agree on (${winner}), which builds work only the operator approves, and that isn't the lead planner's to decide`
      : null;
  const led = unbuilt ? null : leads;
  const settled = (agreed && !held) || Boolean(led);
  return {
    ...c,
    outcome: {
      verdict: counted.verdict,
      result: settled ? "settled" : "asked",
      ...(held || unbuilt ? { held: held ?? unbuilt ?? "" } : {}),
      ...(led ? { led } : {}),
      why: counted.why,
      recommended: winner,
      recommendation: line,
      ...(own ? { lead: own } : {}),
      scores: Object.fromEntries(counted.options.map((o) => [o.key, o.score])),
      ...(counted.amended ? { amended: counted.amended } : {}),
      by,
      at: new Date(now).toISOString(),
    },
  };
}

// What a closed council came down on, in words: the option its ranking put first and, where every seat took it only
// as changed in the last round, the changes with it. The decision a settled council is recorded as.
export function settledOn(c: Council): string {
  const outcome = c.outcome;
  const option = c.options.find((o) => o.key === outcome?.recommended);
  if (!outcome || !option) return "";
  const taken = outcome.verdict === "clear" && outcome.amended?.key === option.key ? outcome.amended.changes : [];
  return taken.length ? `${option.text}, with: ${taken.map((x) => x.change).join("; ")}` : option.text;
}

// A council stood down: the question stopped being its to answer while it sat (`why`: the operator answered or decided
// it, the task is gone, or someone else put it to them), so nothing is decided and nothing asked. Whatever phase it's
// in: the seats' work is kept, and no more is taken.
export function standDown(c: Council, why: string, by: string, now = Date.now()): Council {
  if (c.outcome) throw new Refused(`council ${c.id} is closed already (${c.outcome.result}: ${c.outcome.why})`);
  const counted = tally(c);
  return {
    ...c,
    outcome: {
      verdict: counted.verdict,
      result: "moot",
      moot: why,
      why: counted.why,
      recommended: counted.winner ?? c.options[0]?.key ?? "a",
      recommendation: "",
      scores: Object.fromEntries(counted.options.map((o) => [o.key, o.score])),
      ...(counted.amended ? { amended: counted.amended } : {}),
      by,
      at: new Date(now).toISOString(),
    },
  };
}

// Why a closed council's question is with the operator, in a line: the ask's rule, which the inbox shows.
export function askedBecause(c: Council): string {
  const outcome = c.outcome;
  if (!outcome) return c.rule;
  const found = outcome.verdict === "clear" ? `the council agreed (${outcome.why})` : `the council didn't agree (${outcome.why})`;
  if (c.settles && c.guarded) return `${c.guarded}; ${found}${outcome.held ? `, but ${outcome.held}` : ""}`;
  if (c.settles && c.released && outcome.held) return `${c.released}; ${found}, and ${outcome.held}`;
  return c.settles ? `${c.rule}, and ${found}` : `${c.advises ?? c.rule}; ${found}`;
}

// Why a settled council's decision wasn't asked, in a line: the record's rule.
export function settledBecause(c: Council): string {
  const why = c.outcome?.why ?? "";
  const asks = c.released ?? "the agreement asks";
  if (c.outcome?.led) return `${asks}; the council didn't agree, and ${c.outcome.led}: ${why}`;
  if (c.released) return `${c.released}, and it settled it: ${why}`;
  if (!c.guarded) return `the agreement asks, and the council settled it: ${why}`;
  const followed = [...new Set(c.opinions.flatMap((o) => (o.follows ? [o.follows] : [])))];
  return `${c.guarded}, and every seat found the choice moves none of it${followed.length ? `, or follows ${followed.join(", ")}` : ""}: ${why}`;
}

// --- In words ------------------------------------------------------------------------------------------------------

const optionLine = (o: Option): string => `  (${o.key}) ${o.text}${o.by === "planner" ? "" : `  [added by the ${o.by} seat: ${o.why ?? ""}]`}`;

// How much a seat may write, said where it writes: a refusal for one character too many costs it a turn.
// A member counts words better than characters, so both are said: about six characters a word.
const words = (characters: number): string => `about ${Math.floor(characters / 35) * 5} words; ${characters} characters at most`;
const ROOM = `Each reason is one line (${words(COUNCIL_LIMITS.note)}), and --why a few sentences (${words(COUNCIL_LIMITS.why)}).`;
// How a seat's turn ends: one line. The record holds its scores and reasoning; its last message only wakes the planner.
const ENDS = "End your turn with one line and no more: your seat, your first choice, your confidence. The record has the rest.";
// A principle as a seat reads it: its id, and what it says.
export interface Resting {
  id: string;
  text: string;
  topic?: string | null;
}
// What a seat is told about resting its first choice: on a guarded question, what settles it; and the operator's
// principles, wherever there are some.
function restingLines(c: Council, principles: readonly Resting[]): string[] {
  const listed = principles.map((p) => `        ${p.id}${p.topic ? ` (${p.topic})` : ""}: ${p.text}`);
  if (!c.guarded)
    return principles.length
      ? [`      [--follows <id>]   only where your first choice is plainly what a principle the operator confirmed says:`, ...listed]
      : [];
  return [
    `      [--keeps "<what stays as it is, in a line>"] [--follows <id>]`,
    `This question is guarded: ${c.guarded}. Agreeing isn't enough to settle it. It's settled, and flagged for the operator to review, only if every seat also finds, on its own, that its first choice moves nothing they guard: ${GUARDS}. Where that's plainly true of yours, say so with --keeps and what stays as it is. Where it isn't, or you can't tell, leave it out: the question then goes to the operator with your reasoning, which is what guarded means.${c.theirBuild ? ` Whatever the seats find, (${c.theirBuild}) builds work only the operator approves, and is never settled here.` : ""}`,
    ...(principles.length
      ? [`Or rest it on a principle the operator confirmed, only where your first choice is plainly what it says (--follows <id>):`, ...listed]
      : []),
  ];
}
// What a seat does next, with the commands: the end of its brief, and what a wait prints.
// `principles`: those the operator confirmed that are in force, which a seat may rest its first choice on.
export function nextFor(c: Council, seat: Seat, task: string, now = Date.now(), principles: readonly Resting[] = []): string {
  const { phase, until } = phaseOf(c, now);
  const by = until ? ` The window closes at ${clock(until)}; after it the council goes on without whoever is missing.` : "";
  const keys = c.options.map((o) => `--${o.key} "<score> <why, in a line>"`).join(" ");
  const mine = c.opinions.find((o) => o.seat === seat);
  if (phase === "proposing") {
    if (c.proposals.some((p) => p.seat === seat))
      return `You've had your turn at the options. Wait for the others: a6g council wait ${task} --seat ${seat} (it returns when the options are settled; give Bash a 10-minute timeout).`;
    const room = COUNCIL_LIMITS.options - c.options.length;
    // The result can be no better than the options on the table. Each seat works out what a right answer must do
    // before it reads them as given, and the skeptic's turn is where a missing one is looked for.
    const skeptic = seat === "skeptic";
    return [
      `Now, before you score anything: from your seat's first principles (above), what must a right answer do? Then: do the options cover it, or is one missing: an outcome that differs from these in what people get, and that your seat sees and the others might not?${skeptic ? " Yours is the seat that looks hardest: do less, do nothing yet, or reach the same end more simply." : ""}${by}`,
      room > 0
        ? `  a6g council propose ${task} --seat ${seat} --option "<the outcome, in a few words: ${words(COUNCIL_LIMITS.option)}>" --why "<what the options so far leave out: ${words(COUNCIL_LIMITS.proposeWhy)}>"   (room for ${room} more)`
        : "  (the council already weighs as many options as a question offers)",
      skeptic
        ? `  a6g council propose ${task} --seat ${seat} --none --why "<why nothing smaller, later or simpler would do, in a line>"   (only once you've looked)`
        : `  a6g council propose ${task} --seat ${seat} --none   (the options cover what a right answer must do)`,
      `Then: a6g council wait ${task} --seat ${seat}`,
    ].join("\n");
  }
  if (phase === "weighing") {
    if (mine) return `Your opinion is in. Wait for the others: a6g council wait ${task} --seat ${seat} (give Bash a 10-minute timeout).`;
    return [
      `Now: reason from your seat's first principles, then score every option against what they show, ${SCORE.min} (it would be a mistake) to ${SCORE.max} (plainly right), each with its reason in a line, on your own: you don't see the others' scores until yours are in.${by}`,
      `  a6g council opinion ${task} --seat ${seat} --from "<what is true on your seat's ground, before any option: what you checked, what the operator wrote, what binds>" ${keys} --confidence low|medium|high --why "<how your first choice follows from that>"`,
      `      [--theirs "<why reasoning can't settle this one for the operator: they've already decided this very question otherwise, or it turns on something only they can supply and that would change your choice>"]`,
      `      [--unknown "<the one thing you couldn't check>"]`,
      ...restingLines(c, principles),
      `One option gets your highest score. --from is what you know, not what is usual or what another product does (${words(COUNCIL_LIMITS.ground)}). ${ROOM} --theirs and --unknown are a line each, and only when true. --theirs is rare: with it from any seat the council doesn't settle. It isn't for a question that adds to the brief or departs from it (that's what a change of scope is, and the operator has the council settle those where it agrees), nor for one that would be costly to get wrong (they've asked the council to decide whatever the stakes). Then: a6g council wait ${task} --seat ${seat}`,
    ].join("\n");
  }
  const waitOn = `a6g council wait ${task} --seat ${seat}`;
  if (phase === "debating") {
    if (!mine) return `The seats are answering each other, and yours gave no opinion in time: the council goes on without it. ${ENDS}`;
    if (mine.reply)
      return `You've answered the others. Wait for theirs: ${waitOn} (give Bash a 10-minute timeout). It returns once every seat has answered: with one last question, when the seats said how their gap could be closed, or with nothing more for you.`;
    return [
      `The seats didn't agree. Read the others' reasoning above, once, then answer.${by}`,
      `  a6g council revise ${task} --seat ${seat} ${keys} --confidence low|medium|high --why "<whose point changed your scores, and what it showed you>"${c.guarded ? ' [--keeps "…"] [--follows pN]' : ""}`,
      `  a6g council hold ${task} --seat ${seat} --why "<what their reasoning leaves standing>"`,
      ...(c.guarded
        ? [
            "What your first choice rests on (--keeps, --follows) was said of your scores as they were: with new scores, say it again where it still holds.",
          ]
        : []),
      `Change your scores only for a reason you'd not weighed, never to agree. Your answer (--why) is a few sentences (${words(COUNCIL_LIMITS.reply)}). If what you've read shows reasoning can't settle it for the operator (they've decided this very question otherwise, or it turns on something only they can supply), add --theirs "<why, in a line>" to either.`,
      `If another option would be your first choice with one change to it (the same outcome, completed: not another option), say so on either command: --if-<its letter> "<the change, as it would read after 'with': ${words(COUNCIL_LIMITS.change)}>". Only where it truly would be. Where every seat that differs names such a change for the option that leads, each seat is asked once whether it takes that option so changed, and a council that all would has agreed.`,
      `Then: ${waitOn}`,
    ].join("\n");
  }
  if (phase === "confirming") {
    const amended = amendmentOf(c);
    const option = c.options.find((o) => o.key === amended?.key);
    if (!mine || !amended || !option)
      return `The seats are answering a last question, and yours gave no opinion in time: the council goes on without it. ${ENDS}`;
    if (mine.confirm) return `You've answered. ${ENDS}`;
    return [
      `One last question. The seats didn't all rank (${option.key}) first, and each that didn't said what would make it their first choice:`,
      `  (${option.key}) ${option.text}`,
      ...amended.changes.map((x) => `      with, from the ${x.seat} seat: ${x.change}`),
      `Would (${option.key}), so changed, be your first choice, from your seat?${by}`,
      `  a6g council confirm ${task} --seat ${seat} --accept --confidence low|medium|high --why "<why it would, from your seat>"`,
      `  a6g council confirm ${task} --seat ${seat} --decline --why "<what the change leaves wrong, or makes worse, from your seat>"`,
      `Your answer (--why) is a line or two (${words(COUNCIL_LIMITS.answer)}). Accept only what you'd choose: a change that costs what your seat weighs is a reason to decline, and a council that declines gives the operator a real choice. ${ENDS}`,
    ].join("\n");
  }
  return phase === "closed" ? `The council is closed. ${ENDS}` : `The council has finished: the planner closes it. ${ENDS}`;
}

// What a seat's first choice rests on, as the others and the operator read it.
const restLines = (o: Opinion): string[] => [
  ...(o.keeps ? [`    its first choice keeps what the operator guards as it is: ${o.keeps}`] : []),
  ...(o.follows ? [`    its first choice follows the operator's principle ${o.follows}`] : []),
];

// The council as a seat reads it: the question, the options, its lens, and (once its own opinion is in) the others'.
export function briefFor(
  c: Council,
  seat: Seat,
  task: { id: string; title: string; body: string },
  now = Date.now(),
  principles: readonly Resting[] = []
): string {
  const mine = c.opinions.find((o) => o.seat === seat);
  const phase = phaseOf(c, now).phase;
  // A seat reads the others only once its own scores are in, or it can no longer give any.
  const open = Boolean(mine) || phase === "debating" || phase === "confirming" || phase === "ready" || phase === "closed";
  const others = c.opinions.filter((o) => o.seat !== seat);
  return [
    `Council ${c.id} on task #${task.id} "${task.title}": your seat is ${seat} (${SEAT_NAMES[seat]}).`,
    `Your lens: ${SEAT_LENS[seat]}.`,
    "Reason from first principles, on your seat's ground: down to what is true, then up to what a right answer must do, and only then to the options.",
    ...SEAT_FIRST[seat].map((question) => `  - ${question}`),
    "",
    `The decision: ${c.headline}`,
    `Why it's a question (${c.topic}, ${c.stakes} stakes): ${c.reason}`,
    ...(task.body.trim() ? ["", `The task: ${task.body.trim().slice(0, 1500)}`] : []),
    "",
    "The options:",
    ...c.options.map(optionLine),
    "",
    `Sitting with you: ${c.seats
      .filter((s) => s.seat !== seat)
      .map((s) => s.seat)
      .join(", ")}. ${
      c.settles && c.guarded
        ? "If every seat ranks the same option first, none unsure, and each finds its choice moves nothing the operator guards, the council settles it and the operator reviews it after; otherwise they decide, with your reasoning in front of them."
        : c.settles
          ? `${c.released ? `${c.released}: weigh it as they would. ` : ""}If every seat ranks the same option first, none unsure, the council settles it and the operator reviews it after; otherwise the operator decides, or the lead planner on your ranking where their agreement says so, with your reasoning in front of them.`
          : `${c.advises ?? "The operator decides this one"}: they read your reasoning beside each option.`
    }`,
    ...(open && others.length
      ? [
          "",
          "The other seats:",
          ...others.flatMap((o) => [
            `- ${o.seat} (${o.confidence} confidence): ${c.options.map((option) => `(${option.key}) ${o.scores[option.key]}`).join(", ")}.${o.ground ? ` Reasons from: ${o.ground}` : ""} ${o.why}`,
            ...c.options.map((option) => `    (${option.key}) ${o.notes[option.key] ?? ""}`),
            ...(o.theirs ? [`    says it's the operator's to decide: ${o.theirs}`] : []),
            ...(o.unknown ? [`    couldn't check: ${o.unknown}`] : []),
            ...restLines(o),
            ...(o.reply ? [`    ${o.reply.held ? "held" : "changed its scores"}: ${o.reply.text}`] : []),
            ...(o.reply?.wants ? [`    would rank (${o.reply.wants.key}) first with: ${o.reply.wants.change}`] : []),
          ]),
        ]
      : []),
    "",
    nextFor(c, seat, task.id, now, principles),
  ].join("\n");
}

// What came of a closed council, in a line.
export const cameOf = (outcome: Outcome): string =>
  outcome.result === "moot"
    ? `nothing came of it: ${outcome.moot ?? ""}`
    : `${outcome.result === "settled" ? `${outcome.led ? "decided by the lead planner on the council's ranking" : "settled by the council"}${outcome.decision ? ` (${outcome.decision})` : ""}` : "with the operator"}: ${outcome.why}`;

// The whole council, for the planner and the operator: where it stands, the ranking, and each seat's reasoning.
export function councilText(c: Council, task: { id: string; title: string }, now = Date.now()): string {
  const { phase, until } = phaseOf(c, now);
  const counted = tally(c);
  const stands = c.outcome ? `closed: ${cameOf(c.outcome)}` : `${phase}${until ? ` until ${clock(until)}` : ""}`;
  const turn = (seat: Seat): string => {
    const opinion = c.opinions.find((o) => o.seat === seat);
    if (opinion?.confirm) return opinion.confirm.accepts ? "took the change" : "declined the change";
    if (opinion) return opinion.reply ? (opinion.reply.held ? "held" : "changed its scores") : "opinion in";
    return c.proposals.some((p) => p.seat === seat) ? "had its turn at the options" : c.satAt ? "nothing yet" : "not arrived";
  };
  return [
    `Council ${c.id} on #${task.id} "${task.title}" (${c.topic}, ${c.stakes} stakes): ${stands}`,
    `The decision: ${c.headline}`,
    c.settles && c.guarded
      ? `Guarded (${c.guarded}): a clear result settles it only where every seat finds its first choice moves none of it, or follows a principle of theirs${c.theirBuild ? `, and never on (${c.theirBuild}), which builds work only they approve` : ""}.`
      : c.settles
        ? `${c.released ? `Released (${c.released}). ` : ""}A clear result settles it.`
        : `It advises: ${c.advises ?? "the operator decides"}.`,
    ...(c.outcome?.led ? [`The seats didn't agree, and it's settled all the same: ${c.outcome.led}.`] : []),
    ...(c.principle ? [`The principle that would settle it and others like it, as the team reads it: ${c.principle}`] : []),
    ...(c.outcome?.held ? [`${c.outcome.verdict === "clear" ? "Agreed, and still the operator's" : "Still the operator's"}: ${c.outcome.held}.`] : []),
    ...(c.earlier
      ? [
          `An earlier council on this task (${c.earlier.id}): ${c.earlier.result === "settled" ? "settled" : c.earlier.result === "moot" ? "nothing came of it" : "with the operator"}: ${c.earlier.why}.`,
        ]
      : []),
    "",
    ...counted.options.map(
      (o) =>
        `  (${o.key}) ${o.text}${o.by === "planner" ? "" : `  [added by ${o.by}]`}${counted.voters.length ? `: ${o.score}${o.firsts.length ? `, first choice of ${o.firsts.join(", ")}` : ""}` : ""}`
    ),
    "",
    `Seats: ${c.seats.map((s) => `${s.seat} (weight ${s.weight}; ${turn(s.seat)})`).join("; ")}.`,
    ...(counted.voters.length ? [`So far: ${counted.why}.`] : []),
    ...c.opinions.flatMap((o) => [
      "",
      `${o.seat} (${o.confidence} confidence): ${o.why}`,
      ...(o.ground ? [`    reasons from: ${o.ground}`] : []),
      ...c.options.map((option) => `    (${option.key}) ${o.scores[option.key]}: ${o.notes[option.key] ?? ""}`),
      ...(o.theirs ? [`    says it's the operator's to decide: ${o.theirs}`] : []),
      ...(o.unknown ? [`    couldn't check: ${o.unknown}`] : []),
      ...restLines(o),
      ...(o.reply ? [`    ${o.reply.held ? "held" : "changed its scores"}: ${o.reply.text}`] : []),
      ...(o.reply?.wants ? [`    would rank (${o.reply.wants.key}) first with: ${o.reply.wants.change}`] : []),
      ...(o.confirm
        ? [
            `    asked to take it so changed: ${o.confirm.accepts ? `would (${o.confirm.confidence ?? "medium"} confidence)` : "wouldn't"}: ${o.confirm.text}`,
          ]
        : []),
    ]),
    ...(c.outcome ? ["", `The lead planner: ${c.outcome.recommendation}${c.outcome.lead ? `\n${c.outcome.lead}` : ""}`] : []),
  ].join("\n");
}

// A council in a line, for the planner's context each wake: where it stands and what to do about it.
export function councilLine(c: Council, task: { id: string }, now = Date.now()): string | null {
  if (c.outcome) return null;
  const { phase, until } = phaseOf(c, now);
  const out = waitingFor(c, phase);
  if (phase === "ready")
    return `Council ${c.id} on #${task.id} has finished (${c.opinions.length} of ${c.seats.length} opinions): close it now, a6g council close ${task.id} --recommend "<the one reason for the option it ranks first>" (a6g council show ${task.id} has the ranking).`;
  return `Council ${c.id} on #${task.id} is ${phase}${until ? ` until ${clock(until)}` : ""}: ${c.opinions.length} of ${c.seats.length} opinions in${
    !c.satAt
      ? `; no member has arrived: start one councillor per seat (${seatsOf(c).join(", ")}), each briefed "Council on task ${task.id}, seat: <seat>"`
      : out.length
        ? `; waiting for ${out.join(", ")}`
        : ""
  }. Its members finishing wake you.`;
}
