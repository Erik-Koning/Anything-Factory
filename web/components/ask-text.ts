// How a waiting item's words are read on Waiting on you (components/inbox.tsx): a recommendation's verdict, said in
// bold under the yes; a recommendation without the letter of an option the item doesn't offer; a reason that names
// itself, said once, and the one line of it that says why it's the operator's; how a brief opens. Pure, so the unit
// tests prove it.

// A recommendation that opens with its verdict ("Approve, on conditions: stub stays the default; …", "Yes: one line in
// the env file"): the verdict and the rest. Only a short opening before a colon counts, and none with a quote, a
// bracket or code in it, so "Add '--ulimit nofile=64000:64000' …" stays whole.
export function verdictOf(text: string): { lead: string; rest: string } | null {
  const found = /^([^:'"`(\[{]{2,48}):\s+(\S[\s\S]*)$/.exec(text.trim());
  return found?.[1] && found[2] ? { lead: found[1].trim(), rest: found[2].trim() } : null;
}

// A recommendation that names none of the options, as the yes to it carries it, a line under the yes
// (components/answer-form.tsx): its verdict, where it opens with one ("Approve, on conditions"), said in bold, and the
// rest. A verdict that is itself a yes is left out: the yes says it already. Never cut: a yes doesn't stop short of
// what it agrees to, and nothing is said twice.
export function yesOf(text: string): { verdict: string | null; rest: string } {
  const t = text.trim().replace(/\s+/g, " ");
  const found = verdictOf(t);
  if (!found || /^no\b/i.test(found.lead)) return { verdict: null, rest: t };
  return /^yes\b/i.test(found.lead) ? { verdict: null, rest: capital(found.rest) } : { verdict: found.lead, rest: found.rest };
}

const capital = (text: string): string => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;

// The sentences of a text, in order: cut after a stop, a question or an exclamation mark that a capital follows, and
// never after "e.g." and its like.
export function sentencesOf(text: string): string[] {
  const parts = text.trim().split(/(?<=[.!?][)"'\u201d]?)\s+(?=[A-Z("'\u201c])/);
  const out: string[] = [];
  for (const part of parts) {
    const last = out.at(-1);
    if (last !== undefined && /\b(?:e\.g|i\.e|vs|etc|cf|approx|no)\.$/i.test(last)) out[out.length - 1] = `${last} ${part}`;
    else out.push(part);
  }
  return out;
}

// Words that say whose a decision is: "only you can allow that", "is the operator's", "which Article 3 keeps with you".
const OWNS =
  /\bonly (?:you|the operator)\b|\b(?:is|are|it'?s|stays?|keeps?|kept|rests?) (?:with )?(?:the operator'?s|yours\b|you\b)|\bthe operator'?s (?:own|call|alone)\b|\b(?:yours|you) alone\b/i;

// Why a decision is the operator's, in a line, shown first under "Why you" (the whole reason opens in its place): the
// first sentence of the team's reason that says whose it is, else its first sentence; without its asides in brackets;
// and of a sentence in parts (";"), the part that says whose it is, else the first. A command that closes it ("…is
// the operator's: a6g harness allow …") is left to the rest. `more` says the reason says more than the line; and
// `around` is the whole reason in three: what comes before that sentence, the sentence as the team wrote it, and what
// follows, so the opened reason can mark the sentence already read.
export function whyLead(text: string): { lead: string; more: boolean; around: [string, string, string] } {
  const whole = text.trim().replace(/\s+/g, " ");
  const all = sentencesOf(whole);
  const written = all.find((s) => OWNS.test(s)) ?? all[0] ?? whole;
  const sentence = written.replace(/:\s+a6g\s.*$/, ".").replace(/\s*\([^()]*\)/g, "");
  const parts = sentence.split(/;\s+/);
  const part = parts.find((p) => OWNS.test(p)) ?? parts[0] ?? sentence;
  const lead = capital(/[.!?]$/.test(part) || parts.length === 1 ? part : `${part}.`);
  const at = Math.max(0, whole.indexOf(written));
  return { lead, more: lead !== capital(whole), around: [whole.slice(0, at), written, whole.slice(at + written.length)] };
}

// A recommendation as the item offers it: one that names an option by its letter ("(a) on the team's runs …", from
// options in a note the item doesn't offer, or its reason for the option it does) reads without the letter.
export const unlettered = (text: string): string => capital(text.replace(/^\(?[a-e]\)\s*[:,;.—-]?\s*/, "").trim());

// A reason that opens by naming itself ("Why it's yours: …"): said once, under the page's own label.
export const unlabelled = (text: string): string => text.replace(/^\s*why (?:it'?s|it is) (?:yours|the operator'?s)\s*[:—-]\s*/i, "");

// How a question or a task's brief opens, read first in More detail, and the rest of it, a line to open: its first
// paragraph, or of a long one its first sentences up to `max` characters. Whole (no rest) when little would be left.
export function opening(text: string, max = 420): { first: string; rest: string | null } {
  const whole = text.trim();
  const gap = /\n\s*\n/.exec(whole);
  let first = gap ? whole.slice(0, gap.index).trim() : whole;
  if (first.length > max) {
    let kept = "";
    for (const s of sentencesOf(first)) {
      if (kept && kept.length + s.length + 1 > max) break;
      kept = kept ? `${kept} ${s}` : s;
    }
    if (kept.length <= max * 1.5) first = kept;
  }
  const rest = whole.slice(whole.indexOf(first) + first.length).trim();
  return rest.length < 80 ? { first: whole, rest: null } : { first, rest };
}

// A text in its points, to set each apart: its paragraphs, and each numbered or dashed line ("1. …", "- …") on its own.
export const pointsOf = (text: string): string[] =>
  text
    .split(/\n\s*\n|\n(?=\s*(?:\d{1,2}[.)]|[-*•])\s)/)
    .map((point) => point.trim())
    .filter(Boolean);

// The team's reason to allow a commit that checks less, where its recommendation reads as allowing it ("(a) Allow it:
// the old checkout test is replaced by the new flow's", "Yes, allow this commit: …"): the reason past the verdict, to
// start the operator's own from. Empty otherwise: a recommendation against it is no reason for it.
export function allowReason(recommendation: string | null | undefined): string {
  const said = unlettered(recommendation ?? "").replace(/\s+/g, " ");
  const found = /^(?:yes[,:]?\s*)?allow(?:\s+(?:this commit|that commit|the commit|it|this))?\b\s*(?:[:,;.—-]\s*|\s+(?=because\b))?(.*)$/i.exec(said);
  if (!found) return "";
  return capital((found[1] ?? "").replace(/^because\s+/i, "").trim());
}
