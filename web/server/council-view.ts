// A council (lib/tasks/council.ts) as the pages show it, worked out from the record: one option with what each seat
// made of it, each seat with its scores, and what came of the council in a sentence. Pure: the inbox and Decided for you
// draw from it, and the unit tests prove it.
import type { Grade } from "../../lib/tasks/agreement.ts";
import { type Council, type Opinion, type Option, type Ranked, type Seat, SEAT_LENS, SEAT_NAMES, tally } from "../../lib/tasks/council.ts";

// One seat's read of one option: its score and reason, whether it's the seat's first choice; `score` null for a seat
// that gave no opinion in time.
export interface SeatOnOption {
  seat: Seat;
  name: string;
  weight: number;
  score: number | null;
  note: string;
  first: boolean;
}
export interface OptionView {
  option: Option;
  ranked: Ranked;
  // Where its score puts it, 1 the highest; and how many seats gave an opinion, of how many sit.
  place: number;
  voters: number;
  seated: number;
  seats: SeatOnOption[];
}

const firstOf = (o: Opinion): string => Object.entries(o.scores).reduce((best, entry) => (entry[1] > best[1] ? entry : best))[0];

// What the council made of option `key`, seat by seat in the council's own order (the heaviest first); null when it
// has no such option.
export function optionView(council: Council, key: string): OptionView | null {
  const option = council.options.find((o) => o.key === key);
  const counted = tally(council);
  const ranked = counted.options.find((o) => o.key === key);
  if (!option || !ranked) return null;
  return {
    option,
    ranked,
    place: counted.ranked.indexOf(key) + 1,
    voters: counted.voters.length,
    seated: council.seats.length,
    seats: council.seats.map(({ seat, weight }) => {
      const opinion = council.opinions.find((o) => o.seat === seat);
      return {
        seat,
        name: SEAT_NAMES[seat],
        weight,
        score: opinion ? (opinion.scores[key] ?? null) : null,
        note: opinion?.notes[key] ?? "",
        first: opinion ? firstOf(opinion) === key : false,
      };
    }),
  };
}

// One seat as the whole-council view shows it: what it weighs, how sure it was, its reasoning, each option's score, and
// what it said in the debate (with its scores from before, where it changed them, and the one change that would make
// another option its first choice, where it named one), and its answer to the last question, where one was put.
// `opinion` null: it gave none in time.
export interface SeatView {
  seat: Seat;
  name: string;
  lens: string;
  weight: number;
  opinion: {
    confidence: Grade;
    // What it reasons from (its first principles, on its own ground): none on an opinion from before seats said.
    ground: string | null;
    why: string;
    // Its word that the question is the operator's whatever the ranking, and the one thing it couldn't check.
    theirs: string | null;
    unknown: string | null;
    // What its first choice rests on, on a guarded question: that it moves nothing the operator guards, or the
    // principle of theirs it follows.
    keeps: string | null;
    follows: string | null;
    first: string;
    scores: { key: string; score: number; note: string }[];
    reply: {
      held: boolean;
      text: string;
      before: { key: string; score: number }[] | null;
      sureBefore: Grade | null;
      wants: { key: string; change: string } | null;
    } | null;
    confirm: { accepts: boolean; confidence: Grade | null; text: string } | null;
  } | null;
}
export function seatViews(council: Council): SeatView[] {
  return council.seats.map(({ seat, weight }) => {
    const o = council.opinions.find((x) => x.seat === seat);
    return {
      seat,
      name: SEAT_NAMES[seat],
      lens: SEAT_LENS[seat],
      weight,
      opinion: o
        ? {
            confidence: o.confidence,
            ground: o.ground ?? null,
            why: o.why,
            theirs: o.theirs ?? null,
            unknown: o.unknown ?? null,
            keeps: o.keeps ?? null,
            follows: o.follows ?? null,
            first: firstOf(o),
            scores: council.options.map((option) => ({ key: option.key, score: o.scores[option.key] ?? 0, note: o.notes[option.key] ?? "" })),
            reply: o.reply
              ? {
                  held: o.reply.held,
                  text: o.reply.text,
                  before: o.reply.before ? council.options.map((option) => ({ key: option.key, score: o.reply?.before?.scores[option.key] ?? 0 })) : null,
                  sureBefore: o.reply.before?.confidence ?? null,
                  wants: o.reply.wants ?? null,
                }
              : null,
            confirm: o.confirm ? { accepts: o.confirm.accepts, confidence: o.confirm.confidence ?? null, text: o.confirm.text } : null,
          }
        : null,
    };
  });
}

// The seats that said the question is the operator's to decide whatever the ranking, each with its reason; and what
// each seat couldn't check. Both as the pages name a seat.
export const sentUp = (council: Council): { seat: Seat; name: string; why: string }[] =>
  tally(council).theirs.map((t) => ({ ...t, name: SEAT_NAMES[t.seat] }));
export const unknowns = (council: Council): { seat: Seat; name: string; what: string }[] =>
  tally(council).unknowns.map((u) => ({ ...u, name: SEAT_NAMES[u.seat] }));

// The last question, where the council put one: the option that led, the changes the seats that ranked another first
// named for it, and who would take it so changed. `taken`: every seat that weighed it would, none unsure, so the council
// agreed on the option with those changes. Null when no such question was put.
export interface LastQuestion {
  key: string;
  text: string;
  changes: { seat: Seat; name: string; change: string }[];
  would: Seat[];
  wouldNot: Seat[];
  silent: Seat[];
  taken: boolean;
}
export function lastQuestion(council: Council): LastQuestion | null {
  const counted = tally(council);
  const amended = council.outcome?.amended ?? counted.amended;
  const option = council.options.find((o) => o.key === amended?.key);
  if (!amended || !option) return null;
  return {
    key: option.key,
    text: option.text,
    changes: amended.changes.map((x) => ({ ...x, name: SEAT_NAMES[x.seat] })),
    would: amended.accepted,
    wouldNot: amended.declined,
    silent: council.opinions.filter((o) => !o.confirm).map((o) => o.seat),
    taken: (council.outcome?.verdict ?? counted.verdict) === "clear" && amended.accepted.length === council.opinions.length,
  };
}

// What came of a council, said to whoever reads the page: `you` is the operator themselves (an admin), else they're
// named. A council still at work says so; one that stood down (the operator answered or decided while it sat, or the
// task went elsewhere) says nothing came of it, and why.
export function outcomeWords(council: Council, you: boolean): string {
  const outcome = council.outcome;
  if (!outcome) return "The council is still weighing it.";
  if (outcome.result === "moot")
    return `Nothing came of the council: ${(outcome.moot ?? "the question was no longer its to answer").replace(/[.\s]+$/, "")}.`;
  if (outcome.result === "settled")
    return outcome.led
      ? `The council didn't agree, and under ${you ? "your" : "the operator's"} agreement the lead planner decided on its ranking: flagged for ${you ? "you" : "the operator"} to review.`
      : `The council settled it, and flagged it for ${you ? "you" : "the operator"} to review.`;
  if (outcome.verdict === "clear") return `The council agreed, and it's ${you ? "yours" : "the operator's"} to decide all the same.`;
  if (outcome.verdict === "no-quorum") return `Too few seats gave an opinion to make a council, so it's ${you ? "yours" : "the operator's"} to decide.`;
  return `The council didn't agree, so it's ${you ? "yours" : "the operator's"} to decide.`;
}

// The council a task had before this one, in a line: a second council never hides a first that split.
export function earlierWords(council: Pick<Council, "earlier">, you: boolean): string | null {
  const earlier = council.earlier;
  if (!earlier) return null;
  const came =
    earlier.result === "settled" ? "settled it" : earlier.result === "moot" ? "came to nothing" : `left it with ${you ? "you" : "the operator"}`;
  return `An earlier council on this task (${earlier.id}) ${came}: ${earlier.why.replace(/[.\s]+$/, "")}.`;
}

// Who put an option forward, in a few words.
export const fromWhom = (option: Pick<Option, "by">): string => (option.by === "planner" ? "the planner" : `the ${option.by} seat`);
