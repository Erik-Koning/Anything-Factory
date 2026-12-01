// The working agreement: how readily a team brings a question to its operator, which the operator sets and changes at
// any time (a6g agreement, or the web app). Three parts: a level (five of them, from asking first to deciding on its
// own: the web app's slider), topics that are always or never asked, and the operator's standing instructions in their
// own words. Each change is a control in the team's store (controls.ts), so
// the newest is in force and the rest are its history.
//
// The planner judges a question three ways (its topic, what a wrong call costs, how sure it is), and route() turns
// those into what happens: asked, decided and flagged for the operator, or decided and recorded. The commands that
// ask (a6g task status … question) and record (a6g decision record) both go through it, so a prompt can't loosen it.
// Pure: the web app shows and edits the same agreement with this code.

// From the most asked to the least: each level asks about less than the one before it, and nothing more.
export const LEVELS = ["hands-on", "balanced", "hands-off", "yours-only", "on-its-own"] as const;
export type Level = (typeof LEVELS)[number];
export const LEVEL_MEANS: Record<Level, string> = {
  "hands-on": "asks whenever it's unsure and the call matters, and flags more of what it decides",
  balanced: "asks only when two options still fit and a wrong call would be costly",
  "hands-off": "decides everything that isn't always yours, and flags the calls that matter most",
  "yours-only": "decides even where its council didn't agree, and asks only about what's always yours",
  "on-its-own": "decides everything as best it can, what's always yours too, and flags it for your review",
};
// A level as a person reads it on the slider, and where it sits there (1 to 5).
export const LEVEL_NAMES: Record<Level, string> = {
  "hands-on": "Ask first",
  balanced: "Balanced",
  "hands-off": "When unclear",
  "yours-only": "Only what's yours",
  "on-its-own": "On its own",
};
export const stepOf = (level: Level): number => LEVELS.indexOf(level) + 1;
// The levels a factory version from before the two past hands-off reads: it takes any other for its default.
export const LEVELS_BEFORE = 3;
export const levelAt = (step: unknown): Level | null => {
  const n = typeof step === "number" ? step : typeof step === "string" && /^[1-9]$/.test(step.trim()) ? Number(step) : Number.NaN;
  return Number.isInteger(n) ? (LEVELS[n - 1] ?? null) : null;
};
// What reaches the operator at a level, by the kind of question, for the slider and the agreement's page: it comes to
// them ("asks"), or the team decides it, on the record and flagged where it matters ("decides"). Each level asks
// about one kind fewer than the one before it. As the levels work on a team with a council: with none, nothing can be
// told to be agreed, so a question a council would have weighed is asked.
export const REACHES = ["asks", "decides"] as const;
export type Reach = (typeof REACHES)[number];
export const KINDS = ["likely", "unsure", "split", "guarded", "direction"] as const;
export type Kind = (typeof KINDS)[number];
export const KIND_MEANS: Record<Kind, string> = {
  likely: "A call that matters, when the team is fairly sure what you'd choose",
  unsure: "A costly call, when two options still fit",
  split: "A question its council didn't agree on",
  guarded: "Privacy, the team's rules or work only you approve, where the choice would move what you guard",
  direction: "A question about where the product goes",
};
export const REACH: Record<Level, Record<Kind, Reach>> = {
  "hands-on": { likely: "asks", unsure: "asks", split: "asks", guarded: "asks", direction: "asks" },
  balanced: { likely: "decides", unsure: "asks", split: "asks", guarded: "asks", direction: "asks" },
  "hands-off": { likely: "decides", unsure: "decides", split: "asks", guarded: "asks", direction: "asks" },
  "yours-only": { likely: "decides", unsure: "decides", split: "decides", guarded: "asks", direction: "asks" },
  "on-its-own": { likely: "decides", unsure: "decides", split: "decides", guarded: "decides", direction: "decides" },
};
// What reaches the operator at every level, whatever the slider says.
export const ALWAYS_REACHES = [
  "What only you hold or unlock: a key, an account, money to spend, a fact about your business, a policy only you unlock",
  "A direction proposal, when the team makes one, and ending a journey with finished work",
  "A topic you set to always ask",
  "Building work only you approve, where the council didn't agree on it or the team has none",
] as const;
// Where the council didn't agree, the lead planner decides on its ranking from this level up (council.ts closeCouncil):
// below it, a council that didn't agree is the operator's question.
export const leadDecides = (level: Level): boolean => level === "yours-only" || level === "on-its-own";
// What Article 3 keeps the operator's (RESERVED) is the team's to decide only at the last level, which they choose.
export const releases = (level: Level): boolean => level === "on-its-own";

// How much, for the two things the planner grades: what a wrong call costs, and how sure it is of the operator's choice.
export const GRADES = ["low", "medium", "high"] as const;
export type Grade = (typeof GRADES)[number];
export const STAKES_MEAN: Record<Grade, string> = {
  low: "a revert undoes it, and nobody outside the team sees it",
  medium: "merged work is redone, or people would notice the change",
  high: "it reaches users, real data or money before the operator could see it, changes the scope a lot, or is costly to undo",
};
export const CONFIDENCE_MEANS: Record<Grade, string> = {
  high: "the direction, a recorded decision or the brief says so",
  medium: "it follows from what the operator has said about the product, its users or the company",
  low: "two or more options still fit the direction",
};

// What happens to a question: the operator is asked; the team decides and flags it for them; the team decides.
export const ROUTES = ["ask", "tell", "decide"] as const;
export type Route = (typeof ROUTES)[number];
export const ROUTE_WORDS: Record<Route, string> = { ask: "asked", tell: "decided and flagged", decide: "decided" };

export const TOPICS = ["product", "scope", "design", "technical", "cost", "security", "privacy", "rules", "direction"] as const;
export type Topic = (typeof TOPICS)[number];
export const TOPIC_MEANS: Record<Topic, string> = {
  product: "what a person sees or can do: a behaviour, a default, a limit, an empty or error state",
  scope: "what's in or out: adding to, or dropping from, what the brief or the direction asks for",
  design: "how it looks and reads: layout, wording, visual choices",
  technical: "the platform, the stack, the data model, dependencies, the architecture",
  cost: "what it costs to run, or what the team spends building it",
  security: "who can see or do what: sign-in, permissions, what's exposed",
  privacy: "personal data: collecting, showing, moving or keeping it",
  rules: "the team's own rules and its brief: unlocking a policy, promoting to production, checking less, a brief that contradicts itself or can't be met",
  direction: "where the product goes: a direction proposal, a bigger scope or a new direction, put to the operator as one decision (a6g direction)",
};
// The operator's, whatever the agreement says (Article 3): asked, and not for an agreement to set. The direction is
// theirs (.a6g/direction.md): a council on a direction proposal advises, and they decide. Privacy and the team's rules
// are theirs wherever a choice moves what they guard: on a team with a council such a question is settled only where
// every seat finds, on its own, that its choice moves none of it (council.ts GUARDED_TOPICS); on a team with none,
// and under a hands-on agreement, it's always asked. The one exception is the operator's own to make: at the last
// level (on-its-own, `releases`) the team decides these too, with its council where it has one, and flags each one. A
// direction proposal (a6g direction) is theirs to answer at every level.
export const RESERVED: readonly Topic[] = ["privacy", "rules", "direction"];
export const isReserved = (topic: Topic): boolean => RESERVED.includes(topic);

// What the operator may say of a topic: always ask about it, or never (decided, and flagged when it would have been asked).
export const TOPIC_RULES = ["ask", "decide"] as const;
export type TopicRule = (typeof TOPIC_RULES)[number];
// A topic as the operator sets it, which is one more than is stored for it: it follows the level; it's always asked;
// it's left to the team's council (council.ts), which settles it when it agrees, so they're asked only when it doesn't,
// or the team has no council; or it's never asked.
export const TOPIC_SETTINGS = ["follow", "ask", "council", "decide"] as const;
export type TopicSetting = (typeof TOPIC_SETTINGS)[number];

export interface Agreement {
  level: Level;
  topics: Partial<Record<Topic, TopicRule>>;
  // Of the topics always asked, those left to the council. Kept beside `topics`, not as a rule of its own, so a factory
  // version from before the council reads such a topic as always asked: what it is on a team with no council. An
  // agreement stored before there was the choice has no list, and is read with the default's (normalised): nobody
  // had said, of a topic always asked, whether a council might settle it.
  council?: Topic[];
  // The operator's standing instructions to the planner, in their words.
  notes: string;
  // How often the planner's messages may reach the operator, in place of the team's own setting (team.json contact,
  // lib/contact.ts): absent, the team's own holds.
  contact?: AgreementContact;
  // Whether the team proposes where the product goes next when it has capacity (lib/tasks/direction.ts): absent, as
  // its mode has it (directionSetting).
  direction?: DirectionSetting;
}
// Direction proposals: proposed when the team has capacity, and every `every` cycles ("on"); only when the operator
// asks for one ("asked"); or never ("off").
export const DIRECTION_REVIEWS = ["on", "asked", "off"] as const;
export type DirectionReviews = (typeof DIRECTION_REVIEWS)[number];
export interface DirectionSetting {
  reviews: DirectionReviews;
  every: number;
}
export const DIRECTION_EVERY = { min: 1, max: 12, standard: 3 } as const;
export const DIRECTION_REVIEW_WORDS: Record<DirectionReviews, string> = {
  on: "when the team has capacity, and every few cycles",
  asked: "only when the operator asks for one",
  off: "never",
};
// The setting in force: the agreement's, else a team in cycles proposes ("on") and one with a finish line only when
// asked, where anything past the finish line is a change of scope.
export const directionSetting = (agreement: Pick<Agreement, "direction">, mode: "finish" | "cycles"): DirectionSetting =>
  agreement.direction ?? { reviews: mode === "cycles" ? "on" : "asked", every: DIRECTION_EVERY.standard };
export const directionWords = (setting: DirectionSetting): string =>
  setting.reviews === "on"
    ? `when the team has capacity, and a step back every ${setting.every} cycle${setting.every === 1 ? "" : "s"}`
    : DIRECTION_REVIEW_WORDS[setting.reviews];
function directionFrom(input: unknown): DirectionSetting | null | { problem: string } {
  if (input === undefined || input === null || input === "") return null;
  const raw = input as { reviews?: unknown; every?: unknown };
  if (!isOneOf(raw.reviews, DIRECTION_REVIEWS)) return { problem: `Direction proposals: ${DIRECTION_REVIEWS.join(", ")}.` };
  const every = raw.every === undefined || raw.every === null || raw.every === "" ? DIRECTION_EVERY.standard : Number(raw.every);
  if (!Number.isInteger(every) || every < DIRECTION_EVERY.min || every > DIRECTION_EVERY.max)
    return { problem: `A step back every ${DIRECTION_EVERY.min} to ${DIRECTION_EVERY.max} cycles.` };
  return { reviews: raw.reviews, every };
}
// As team.json's contact: everything open together at most once per `everyMin` ("digest"), or each message as soon as
// it's needed ("priority", whose everyMin is 0).
export interface AgreementContact {
  mode: "digest" | "priority";
  everyMin: number;
}
export const CONTACT_MODES = ["digest", "priority"] as const;
// A digest's window: from a quarter of an hour to a week.
export const CONTACT_EVERY = { min: 15, max: 7 * 24 * 60 } as const;
// What a team works under until its operator says otherwise. A change of scope is never the planner's alone (Article
// 3): the default always asks about it, and leaves it to the council where the team has one, which settles it only
// when every seat agrees and records it as a team decision in the task graph (graph.ts).
export const DEFAULT_AGREEMENT: Agreement = { level: "balanced", topics: { scope: "ask" }, council: ["scope"], notes: "" };
export const NOTES_MAX = 2000;

const isOneOf = <T extends string>(value: unknown, values: readonly T[]): value is T =>
  typeof value === "string" && (values as readonly string[]).includes(value);
export const isLevel = (value: unknown): value is Level => isOneOf(value, LEVELS);
export const isGrade = (value: unknown): value is Grade => isOneOf(value, GRADES);
export const isTopic = (value: unknown): value is Topic => isOneOf(value, TOPICS);
export const isTopicRule = (value: unknown): value is TopicRule => isOneOf(value, TOPIC_RULES);
export const settingOf = (agreement: Pick<Agreement, "topics" | "council">, topic: Topic): TopicSetting => {
  const rule = agreement.topics[topic];
  return rule === "ask" && agreement.council?.includes(topic) ? "council" : (rule ?? "follow");
};

// By level, then what a wrong call costs, then how sure the team is. `balanced` is what the planner's rules always
// said: ask only when two options still fit and a wrong call would be costly.
const TABLES: Record<Level, Record<Grade, Record<Grade, Route>>> = {
  "hands-on": {
    low: { high: "decide", medium: "decide", low: "tell" },
    medium: { high: "decide", medium: "tell", low: "ask" },
    high: { high: "tell", medium: "ask", low: "ask" },
  },
  balanced: {
    low: { high: "decide", medium: "decide", low: "decide" },
    medium: { high: "decide", medium: "decide", low: "tell" },
    high: { high: "tell", medium: "tell", low: "ask" },
  },
  "hands-off": {
    low: { high: "decide", medium: "decide", low: "decide" },
    medium: { high: "decide", medium: "decide", low: "decide" },
    high: { high: "decide", medium: "tell", low: "tell" },
  },
  // The two levels past hands-off grade a question as it does: what they change is what a council may settle, and
  // what's always the operator's (leadDecides, releases).
  "yours-only": {
    low: { high: "decide", medium: "decide", low: "decide" },
    medium: { high: "decide", medium: "decide", low: "decide" },
    high: { high: "decide", medium: "tell", low: "tell" },
  },
  "on-its-own": {
    low: { high: "decide", medium: "decide", low: "decide" },
    medium: { high: "decide", medium: "decide", low: "decide" },
    high: { high: "decide", medium: "tell", low: "tell" },
  },
};
// A level's table, for showing it: rows by stakes, columns by confidence.
export const tableOf = (level: Level): Record<Grade, Record<Grade, Route>> => TABLES[level];

// A question as the planner judged it.
export interface Judged {
  topic: Topic;
  stakes: Grade;
  confidence: Grade;
}
export interface Routed {
  route: Route;
  // Why, in words: the record of a decision keeps it, and a refusal says it.
  rule: string;
}

// What the agreement does with a question. `operator.technical` false (team.json) means the platform and the stack are
// never asked, as that team's rules already say. `operator.council`: the team has a council, which weighs what would
// be asked; at the last level it settles what's the operator's by Article 3 too, so such a question still goes to it
// ("ask"), and on a team with none the planner decides it and flags it. `overturned`: a decision on this topic the
// operator has overturned since they last set the agreement (decisions.ts overturnedOn): what the last level left to
// the team is theirs again until they set it anew, as it is for a council.
export function route(
  agreement: Agreement,
  { topic, stakes, confidence }: Judged,
  operator: { technical: boolean; council?: boolean } = { technical: true },
  overturned: string | null = null
): Routed {
  if (isReserved(topic)) {
    if (!releases(agreement.level)) return { route: "ask", rule: `${topic} is always the operator's (Article 3), whatever the agreement says` };
    if (overturned)
      return {
        route: "ask",
        rule: `${topic} is the operator's (Article 3), and they overturned ${overturned}, decided for them on it: it's theirs again until they set the agreement anew`,
      };
    return operator.council
      ? { route: "ask", rule: `${topic} is the operator's (Article 3), and their agreement is ${agreement.level}: the council decides it for them` }
      : { route: "tell", rule: `${topic} is the operator's (Article 3), and their agreement is ${agreement.level}: decided for them, and flagged` };
  }
  const table = TABLES[agreement.level][stakes][confidence];
  const graded = `${stakes} stakes with ${confidence} confidence`;
  // Never asked: what the table would have asked is decided and flagged instead.
  const unasked = (why: string): Routed => ({
    route: table === "ask" ? "tell" : table,
    rule:
      table === "ask"
        ? `${why}; ${graded} would be asked at ${agreement.level}, so it's flagged`
        : `${why}; ${graded} is ${ROUTE_WORDS[table]} at ${agreement.level}`,
  });
  if (topic === "technical" && !operator.technical)
    return unasked("the operator isn't technical, so the platform and the stack are never asked (team.json operator.technical)");
  const set = agreement.topics[topic];
  if (set === "ask") return { route: "ask", rule: `the agreement always asks about ${topic}` };
  if (set === "decide") return unasked(`the agreement never asks about ${topic}`);
  return { route: table, rule: `${agreement.level}: ${graded} is ${ROUTE_WORDS[table]}` };
}

// Control and format characters (a bidirectional override, a zero-width space, a terminal escape), as lib/untrusted.ts
// names them: the instructions go into an agent's context as the operator typed them, without those.
const UNSHOWN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;
export const cleanNotes = (text: string): string =>
  text
    .split(/\r\n|\r|\n/)
    .map((line) => line.replace(UNSHOWN, " ").trimEnd())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

// How often messages may go, from what a form or a command gave: nothing (the team's own setting), or a mode and, for a
// digest, its window in minutes.
function contactFrom(input: unknown): AgreementContact | null | { problem: string } {
  if (input === undefined || input === null || input === "" || input === "team") return null;
  const given = input as { mode?: unknown; everyMin?: unknown };
  if (typeof input !== "object" || !isOneOf(given.mode, CONTACT_MODES))
    return {
      problem: "Messages: a digest (everything open together, at most once per window), as soon as they're needed, or as the team's own settings say.",
    };
  if (given.mode === "priority") return { mode: "priority", everyMin: 0 };
  const every = Number(given.everyMin);
  if (!Number.isInteger(every) || every < CONTACT_EVERY.min || every > CONTACT_EVERY.max)
    return { problem: `A digest goes at most once per window, from ${CONTACT_EVERY.min} minutes to a week: say how long.` };
  return { mode: "digest", everyMin: every };
}

// A window in words, exactly: "4 h", "30 min", "2 d", "1.5 h", "1 h 40 min".
export const everyWords = (minutes: number): string =>
  minutes % 1440 === 0
    ? `${minutes / 1440} d`
    : minutes < 60
      ? `${minutes} min`
      : minutes % 30 === 0
        ? `${minutes / 60} h`
        : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
export const contactWords = (contact: AgreementContact): string =>
  contact.mode === "priority" ? "each as soon as it's needed" : `a digest, at most one every ${everyWords(contact.everyMin)}`;

// The topics left to the council, of those named: only ones the agreement always asks about.
const leftToCouncil = (topics: Agreement["topics"], named: unknown, also: Iterable<Topic> = []): Topic[] => {
  const left = new Set<unknown>([...(Array.isArray(named) ? named : []), ...also]);
  return TOPICS.filter((topic) => left.has(topic) && topics[topic] === "ask");
};

// An agreement from what a form or a command gave, or what's wrong with it. Each topic comes as it's set (a
// TopicSetting); one that was stored comes as its rule, with the list of those left to the council beside it.
export function agreementFrom(input: {
  level?: unknown;
  topics?: unknown;
  council?: unknown;
  notes?: unknown;
  contact?: unknown;
  direction?: unknown;
}): Agreement | { problem: string } {
  if (!isLevel(input.level)) return { problem: `Choose a level: ${LEVELS.join(", ")}.` };
  const topics: Agreement["topics"] = {};
  const left: Topic[] = [];
  for (const [topic, rule] of Object.entries((input.topics ?? {}) as Record<string, unknown>)) {
    if (rule === undefined || rule === null || rule === "" || rule === "follow") continue;
    if (!isTopic(topic)) return { problem: `There's no topic ${topic}: ${TOPICS.filter((t) => !isReserved(t)).join(", ")}.` };
    if (isReserved(topic)) return { problem: `${topic} is always asked (Article 3): it isn't the agreement's to set.` };
    if (rule === "council") {
      topics[topic] = "ask";
      left.push(topic);
      continue;
    }
    if (!isTopicRule(rule)) return { problem: `${topic}: always ask, leave it to the council, never ask, or follow the level.` };
    topics[topic] = rule;
  }
  const notes = cleanNotes(typeof input.notes === "string" ? input.notes : "");
  if (notes.length > NOTES_MAX) return { problem: `Keep the standing instructions to ${NOTES_MAX.toLocaleString("en")} characters.` };
  const contact = contactFrom(input.contact);
  if (contact && "problem" in contact) return contact;
  const direction = directionFrom(input.direction);
  if (direction && "problem" in direction) return direction;
  return {
    level: input.level,
    topics,
    council: leftToCouncil(topics, input.council, left),
    notes,
    ...(contact ? { contact } : {}),
    ...(direction ? { direction } : {}),
  };
}

// An agreement as stored, read back whatever wrote it: an unknown level or topic falls back rather than throwing. One
// stored before a topic could be left to the council has no list of those: the default's holds.
export function normalised(agreement: Partial<Agreement> | null | undefined): Agreement {
  const council = agreement?.council ?? DEFAULT_AGREEMENT.council;
  const made = agreementFrom({
    level: agreement?.level,
    topics: agreement?.topics,
    council,
    notes: agreement?.notes,
    contact: agreement?.contact,
    direction: agreement?.direction,
  });
  if (!("problem" in made)) return made;
  const contact = contactFrom(agreement?.contact);
  const direction = directionFrom(agreement?.direction);
  const topics = Object.fromEntries(
    Object.entries(agreement?.topics ?? {}).filter(([topic, rule]) => isTopic(topic) && !isReserved(topic) && isTopicRule(rule))
  ) as Agreement["topics"];
  return {
    level: isLevel(agreement?.level) ? agreement.level : DEFAULT_AGREEMENT.level,
    topics,
    council: leftToCouncil(topics, council),
    notes: cleanNotes(String(agreement?.notes ?? "")).slice(0, NOTES_MAX),
    ...(contact && !("problem" in contact) ? { contact } : {}),
    ...(direction && !("problem" in direction) ? { direction } : {}),
  };
}

const sameContact = (a: AgreementContact | undefined, b: AgreementContact | undefined): boolean =>
  (a?.mode ?? null) === (b?.mode ?? null) && (a?.everyMin ?? null) === (b?.everyMin ?? null);
const sameDirection = (a: DirectionSetting | undefined, b: DirectionSetting | undefined): boolean =>
  (a?.reviews ?? null) === (b?.reviews ?? null) && (a?.every ?? null) === (b?.every ?? null);
export const sameAgreement = (a: Agreement, b: Agreement): boolean =>
  a.level === b.level &&
  a.notes === b.notes &&
  sameContact(a.contact, b.contact) &&
  sameDirection(a.direction, b.direction) &&
  TOPICS.every((topic) => settingOf(a, topic) === settingOf(b, topic));

// The agreement in a few lines, for the planner's context, a6g agreement and a6g status. Without the standing
// instructions, which the caller places (clipped in a context, whole in a message). `operator.council`: the team has a
// council, so what's left to it is said apart; on a team with none such a topic is always asked, and is listed so.
export function agreementLines(agreement: Agreement, operator: { technical: boolean; council?: boolean } = { technical: true }): string[] {
  // A team whose operator isn't technical never asks the stack, whatever the agreement says of it.
  const theirs = (topic: Topic): boolean => topic !== "technical" || operator.technical;
  const set = (...settings: TopicSetting[]): Topic[] => TOPICS.filter((topic) => settings.includes(settingOf(agreement, topic)) && theirs(topic));
  const asked = operator.council ? set("ask") : set("ask", "council");
  const left = operator.council ? set("council") : [];
  const never = set("decide");
  if (!operator.technical) never.push("technical");
  return [
    `Level ${agreement.level}: the team ${LEVEL_MEANS[agreement.level]}.`,
    [
      asked.length ? `Always asked: ${asked.join(", ")}.` : null,
      left.length ? `Left to the council, which settles it when every seat agrees (asked when it doesn't): ${left.join(", ")}.` : null,
      never.length ? `Never asked (decided, and flagged when it matters): ${never.join(", ")}.` : null,
      releases(agreement.level)
        ? `Nothing is asked for being the operator's by Article 3 (${RESERVED.join(", ")}): ${operator.council ? "the council decides those too, each one flagged for their review" : "the team decides those too, each one flagged for their review"}. A direction proposal is still theirs to answer.`
        : operator.council && agreement.level !== "hands-on"
          ? `The operator's: direction always; privacy and rules wherever a choice moves what they guard (the council settles one only when every seat finds its choice moves none of it, or follows a principle they confirmed).`
          : `Always the operator's: ${RESERVED.join(", ")}.`,
      operator.council && leadDecides(agreement.level)
        ? `Where the council doesn't agree, the lead planner decides on its ranking and flags it${releases(agreement.level) ? ": never to build work only the operator approves, which the seats agree on or the operator decides" : ": never what the operator guards (that's settled by seats that agree, or by them), nor where a seat says the question is theirs or fewer than half the seats weighed it"}.`
        : null,
    ]
      .filter(Boolean)
      .join(" "),
    ...(agreement.contact ? [`Messages to the operator, by the agreement: ${contactWords(agreement.contact)}.`] : []),
    ...(agreement.direction ? [`Direction proposals, by the agreement: ${directionWords(agreement.direction)}.`] : []),
  ];
}

const SETTING_WORDS: Record<TopicSetting, string> = {
  ask: "always asked",
  council: "left to the council, which settles it when it agrees (asked when it doesn't, or the team has none)",
  decide: "never asked",
  follow: "follows the level again",
};
// What changed between two agreements, in words, for the history and the message to the planner.
export function agreementChanges(before: Agreement, after: Agreement): string[] {
  const changes: string[] = [];
  if (before.level !== after.level) changes.push(`level ${before.level} → ${after.level}`);
  for (const topic of TOPICS) {
    const now = settingOf(after, topic);
    if (settingOf(before, topic) !== now) changes.push(`${topic}: ${SETTING_WORDS[now]}`);
  }
  if (before.notes !== after.notes)
    changes.push(after.notes ? (before.notes ? "standing instructions changed" : "standing instructions added") : "standing instructions removed");
  if (!sameContact(before.contact, after.contact))
    changes.push(after.contact ? `messages: ${contactWords(after.contact)}` : "messages: as the team's own settings say again");
  if (!sameDirection(before.direction, after.direction))
    changes.push(after.direction ? `direction proposals: ${directionWords(after.direction)}` : "direction proposals: as the team's mode has them again");
  return changes;
}
