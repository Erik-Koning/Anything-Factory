// People's data in words from outside, taken out before anything is kept (Article 8): an error's message, the address of
// a page, what someone wrote to support. What has a shape is replaced by what it was, so a sentence still reads; the
// ids, numbers and tokens go too, since they point at someone. A person's name in the middle of a sentence has no shape:
// a few plain forms of it are known ("my name is …", a sign-off), and the rest is for whoever sends it to leave out
// (docs/release.md says so). Pure.

import { isIPv6 } from "node:net";

const digits = (text: string): string => text.replace(/\D/g, "");
// Card numbers hold to a check digit, so a long order number isn't called one.
function isCard(text: string): boolean {
  const all = digits(text);
  if (all.length < 13 || all.length > 19) return false;
  const sum = [...all].reverse().reduce((total, digit, i) => {
    const n = Number(digit) * (i % 2 ? 2 : 1);
    return total + (n > 9 ? n - 9 : n);
  }, 0);
  return sum % 10 === 0;
}
// A date and time is digits and dashes too.
const isTime = (text: string): boolean => /^\d{4}-\d{2}-\d{2}/.test(text.trim());

// What a field is called when what it holds is someone's, or opens something: DB_PASSWORD, accessToken, x-api-key,
// customer_name. By its words, however they're joined, so a file_name or a hostname stays.
const SECRET = /^(?:password|passwd|passphrase|passcode|pwd|pgpassword|secret|token|session|cookie|authorization|credentials?|apikey)$/;
const KEYS = /^(?:api|access|private|secret|auth|signing|encryption|service|master)$/;
const PERSON =
  /^(?:firstname|lastname|fullname|username|surname|user|customer|patient|guest|email|mail|phone|telephone|mobile|fax|dob|birthday|birthdate|ssn|sin|iban|ip)$/;
const WHERE = /^(?:address|street|city|postcode|zip|zipcode)$/;
const WHOSE =
  /^(?:first|last|full|user|customer|client|contact|billing|shipping|account|guest|member|patient|person|legal|given|family|maiden|nick|display|holder|owner|recipient|sender)$/;
type Holds = "a secret" | "a person" | "a place";
function holds(field: string): Holds | null {
  const words = field
    .replace(/([a-z\d])([A-Z])/g, "$1_$2")
    .toLowerCase()
    .split(/[^a-z\d]+/)
    .filter(Boolean);
  const [last = "", before = ""] = [words.at(-1), words.at(-2)];
  if (words.some((word) => SECRET.test(word)) || (last === "key" && KEYS.test(before))) return "a secret";
  if (WHERE.test(last) || (last === "code" && /^(?:postal|zip)$/.test(before))) return "a place";
  if (PERSON.test(last) || (last === "date" && before === "birth") || (last === "name" && (words.length === 1 || WHOSE.test(before)))) return "a person";
  return null;
}
const THING =
  /\b(?:class|file|function|module|table|column|host|path|component|event|package|method|constraint|index|variable|type|command|branch|job|queue|topic|bucket|field|key)\s$/i;
// What it holds: quoted, or up to what ends it. A name goes on over a space, an address up to the next field, and a
// header's words to the end of its line.
const FIELD = /(\\?["'])?(?<![\p{L}\p{N}_.-])([\p{L}_][\p{L}\p{N}_.-]{0,60})\1(\s*[:=]\s*)/gu;
const QUOTED = /^(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\\"(?:(?!\\").)*\\")/;
const ENDS: Record<Holds, RegExp> = {
  "a secret": /^[^\s,;&}\])]+/,
  "a person":
    /^[^\s,;&}\])]+(?:[ \t]+(?:(?:van|von|der|den|de|del|della|di|da|dos|la|le|bin|al)[ \t]+){0,2}\p{Lu}[\p{L}'’.-]*(?![\p{L}\p{N}_.-]*\s*[:=])){0,3}/u,
  "a place": /^(?:(?![\w-]+\s*=)[^\n;&}\])"]){1,200}/,
};
function withoutFields(text: string): string {
  let out = "";
  let at = 0;
  for (const found of text.matchAll(FIELD)) {
    const [all, , field = ""] = found;
    if (found.index < at) continue;
    const what = holds(field);
    // "Class name: Basket" is nobody's.
    if (!what || (field.toLowerCase() === "name" && THING.test(text.slice(Math.max(0, found.index - 20), found.index)))) continue;
    const from = found.index + all.length;
    const rest = text.slice(from);
    const header = /^(?:proxy-)?authorization$|cookie$/i.test(field) ? /^[^\n"'}]+/ : null;
    const value = (QUOTED.exec(rest) ?? (header ?? ENDS[what]).exec(rest))?.[0];
    if (!value) continue;
    out += `${text.slice(at, from)}[left out]`;
    at = from + value.trimEnd().length;
  }
  return out + text.slice(at);
}
// "The password is wrong" says nothing; "the password is hunter2" does.
const PLAIN =
  /^(?:wrong|incorrect|correct|invalid|valid|missing|required|expired|empty|null|undefined|blank|unknown|not|no|too|already|set|being|in|the|a|an|needed|weak|short|long|ok|okay|stored|sent|used|saved|reset|changed|never|always|still|now|different|rejected|refused|accepted|malformed|revoked|unset)\b/i;
const ROAD =
  "Street|St|Avenue|Ave|Road|Rd|Boulevard|Blvd|Drive|Dr|Lane|Ln|Court|Ct|Way|Place|Pl|Square|Sq|Terrace|Crescent|Cres|Highway|Hwy|Parkway|Pkwy|Close|Row";
const POSTAL = "[A-Z]\\d[A-Z][ -]\\d[A-Z]\\d|[A-Z]{1,2}\\d[A-Z\\d]? \\d[A-Z]{2}|[A-Z]{2} \\d{5}(?:-\\d{4})?";

// Each is bounded, or begins where a run of its characters does, so a stranger's long line can't hold the factory up.
type Shape = [RegExp, string | ((found: string, ...groups: string[]) => string)];
const BEFORE: Shape[] = [
  [/\bbearer\s+[\w.~+/=-]{8,}/gi, "[a token]"],
  [/\beyJ[\w-]{8,}\.[\w-]+(?:\.[\w-]*)?/g, "[a token]"],
  // Who signed in, and everything after an address's "?" or "#".
  [/\b([a-z][a-z\d+.-]{0,30}:\/\/)[^\s/@"']+@/gi, "$1"],
  [/(\bhttps?:\/\/[^\s?#"'<>]+|(?<![\w/])\/[\w./~%-]+)[?#][^\s"'<>)]*/gi, "$1"],
  // What a database says it already has.
  [/(\((?:[\w", ]+)\)=\()[^)\n]*(\))/g, "$1[left out]$2"],
  [/(\bDuplicate entry )('(?:[^'\n]*)'|"(?:[^"\n]*)")/gi, "$1[left out]"],
];
const SHAPES: Shape[] = [
  [
    /(\b(?:password|passphrase|passcode|pin|secret|token|api key) (?:is|was)\s+)(["']?[^\s"',;]+["']?)/gi,
    (all, before = "", value = "") => (PLAIN.test(value.replace(/^["']/, "")) ? all : `${before}[left out]`),
  ],
  [/(?<![\p{L}\p{N}._%+'-])[\p{L}\p{N}._%+'-]+(?:@|%40)(?:[\p{L}\p{N}-]+\.)+\p{L}[\p{L}\p{N}-]+/giu, "[an email]"],
  [/\b[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\b/gi, "[an id]"],
  [/\b\d{3}-\d{2}-\d{4}\b/g, "[an id]"],
  [/\b[A-Z]{2}\d{2}(?: ?[A-Z\d]{4}){3,7}(?: ?[A-Z\d]{1,3})?\b/g, "[an account number]"],
  [/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, "[an address]"],
  [/(?<![\w:.])(?:[0-9a-f]{0,4}:){2,7}[0-9a-f]{0,4}(?![\w:])/gi, (found) => (found !== "::" && isIPv6(found) ? "[an address]" : found)],
  [
    /(\b(?:born|birthday|birth ?date|date of birth|dob)\b[^\d\n]{0,15})(?:\d{1,4}[-/. ][\p{L}\d]{1,9}[-/. ]\d{1,4}|\p{Lu}\p{L}{2,8}\.? \d{1,2},? \d{4})/giu,
    "$1[a date]",
  ],
  [
    new RegExp(
      `\\b\\d{1,6}[A-Za-z]?\\s+(?:\\p{Lu}[\\p{L}'’.-]*\\s+){1,4}(?:${ROAD})\\b\\.?(?:,?\\s+(?:Apt|Unit|Suite|#)\\.?\\s*[\\w-]+)?(?:,\\s*\\p{Lu}[\\p{L}.'’-]*(?:\\s\\p{Lu}\\p{Ll}+){0,2})?(?:,?\\s+(?:${POSTAL}))?`,
      "gu"
    ),
    "[an address]",
  ],
  [new RegExp(`\\b(?:${POSTAL.split("|").slice(0, 2).join("|")})\\b`, "g"), "[a postcode]"],
  [/\b\d(?:[ -]?\d){12,18}\b/g, (found) => (isCard(found) ? "[a card number]" : found)],
  [
    /(?<![\w.#:/-])(?:\+|00)?\(?\d{1,4}\)?(?:[ .-]?\(?\d{2,4}\)?){2,5}(?![\w:/-]|\.\d)/g,
    (found) => (digits(found).length >= 8 && digits(found).length <= 15 && /[ .()+-]/.test(found.trim()) && !isTime(found) ? "[a phone number]" : found),
  ],
  // With nothing between its digits it's a phone number where a word says so, or by North America's own shape.
  [/(\b(?:tel|telephone|phone|call|text|mobile|cell|fax|ring|whatsapp)\b[^\d\n]{0,12})\d{7,15}\b/gi, "$1[a phone number]"],
  [/(?<![\w.#:/-])[2-9]\d{2}[2-9]\d{6}(?![\w:/-]|\.\d)/g, "[a phone number]"],
  // What no word is: long, and of letters and digits together. A commit is one too, and is kept beside, not in the words.
  [/(?<![\w-])(?=[\w-]*\d)(?=[\w-]*[a-z])[\w-]{32,}/gi, "[a token]"],
  // Shorter, where it's a whole part of an address: an invitation, a reset.
  [/(?<=\/)(?=[\w-]*\d)(?=[\w-]*[a-z])[\w-]{16,}(?=[/\s"')]|$)/gi, "[a token]"],
  [/\b((?:[Mm]y name is|I am|I'm|I’m|[Dd]ear|Mr\.?|Mrs\.?|Ms\.?|Dr\.?)\s+)(?:\p{Lu}[\p{L}'’-]+)(?:\s+\p{Lu}[\p{L}'’-]+){0,3}/gu, "$1[a name]"],
  [
    /((?:^|\n)[ \t]*(?:[Tt]hanks|[Tt]hank you|[Mm]any thanks|[Rr]egards|[Kk]ind regards|[Bb]est regards|[Bb]est|[Cc]heers|[Ss]incerely|[Yy]ours)[ \t]*[,.!-]*[ \t]*\n+\s*)\p{Lu}[\p{L}'’ .-]{1,60}(?=\n|$)/gu,
    "$1[a name]",
  ],
  // The home folder in a stack trace is a person's name.
  [/(\/(?:Users|home)\/|\\Users\\)[^/\\\s:]+/g, "$1[a name]"],
];
const taken = (text: string, shapes: Shape[]): string =>
  shapes.reduce((words, [shape, instead]) => (typeof instead === "string" ? words.replace(shape, instead) : words.replace(shape, instead)), text);

// Fields go between the two: after an address's own query, whose fields go with it, and before the shapes a value may hold.
export const withoutPeople = (text: string): string => taken(withoutFields(taken(text, BEFORE)), SHAPES);
