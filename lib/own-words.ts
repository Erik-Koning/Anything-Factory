// What the factory itself said in a line, and nothing that was put into it: for a support bundle (lib/support.ts). A
// log line is one of the factory's sentences with a team's words in its gaps: a task's title, a person's name, a path.
// The sentences are in the factory's own source, so they're read from there, and a line is shown as the sentence it was
// made from, each gap as "…" unless what's in it can say nothing of anyone: a time, an error's code, and a number or a
// version where the sentence around it makes it one. What was made from no sentence of the factory's isn't shown at all.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { FACTORY_ROOT } from "./paths.ts";

// The strings of a source file, each as the parts between its gaps ("…" and '…' have one part).
export function stringsIn(source: string): string[][] {
  const found: string[][] = [];
  let i = 0;
  const quoted = (quote: string): void => {
    let text = "";
    for (i++; i < source.length && source[i] !== quote && source[i] !== "\n"; i++) {
      if (source[i] === "\\") text += unescaped(source[++i] ?? "");
      else text += source[i];
    }
    i++;
    found.push([text]);
  };
  const template = (): void => {
    const parts: string[] = [];
    let text = "";
    for (i++; i < source.length && source[i] !== "`"; i++) {
      if (source[i] === "\\") text += unescaped(source[++i] ?? "");
      else if (source[i] === "$" && source[i + 1] === "{") {
        i += 2;
        code(true);
        i--;
        parts.push(text);
        text = "";
      } else text += source[i];
    }
    i++;
    found.push([...parts, text]);
  };
  // Code up to the end, or up to the } that closes a template's gap.
  const code = (inGap: boolean): void => {
    let depth = 0;
    let before = "";
    while (i < source.length) {
      const c = source[i] as string;
      if (c === '"' || c === "'") quoted(c);
      else if (c === "`") template();
      else if (c === "/" && source[i + 1] === "/") while (i < source.length && source[i] !== "\n") i++;
      else if (c === "/" && source[i + 1] === "*") i = Math.max(source.indexOf("*/", i + 2), i) + 2;
      else if (c === "/" && (/[(,=:[!&|?{};+>]$/.test(before) || /\b(?:return|typeof|case|in|of)$/.test(before))) regex();
      else {
        if (c === "{") depth++;
        if (c === "}" && depth-- === 0 && inGap) return void i++;
        if (!/\s/.test(c)) before = `${before}${c}`.slice(-8);
        else if (/\w$/.test(before)) before = `${before} `.slice(-8).trimStart();
        i++;
        continue;
      }
      before = "x";
    }
  };
  const regex = (): void => {
    let inClass = false;
    for (i++; i < source.length && source[i] !== "\n"; i++) {
      if (source[i] === "\\") i++;
      else if (source[i] === "[") inClass = true;
      else if (source[i] === "]") inClass = false;
      else if (source[i] === "/" && !inClass) break;
    }
    i++;
  };
  code(false);
  return found;
}
const unescaped = (c: string): string => ({ n: "\n", t: "\t" })[c] ?? c;

// An error's code or a status. By name: a surname in capitals can begin with an E too.
const CODE = [
  ...["ACCES", "ADDRINUSE", "ADDRNOTAVAIL", "AGAIN", "AI_AGAIN", "BADF", "BUSY", "CANCELED", "CONNABORTED", "CONNREFUSED", "CONNRESET", "EXIST"],
  ...["HOSTUNREACH", "INVAL", "IO", "ISDIR", "LOOP", "MFILE", "NAMETOOLONG", "NETUNREACH", "NFILE", "NOENT", "NOMEM", "NOSPC", "NOTCONN"],
  ...["NOTDIR", "NOTEMPTY", "NOTFOUND", "PERM", "PIPE", "PROTO", "ROFS", "SRCH", "TIMEDOUT", "TXTBSY", "XDEV"],
].join("|");
const CODES = new RegExp(`\\b(?:E(?:${CODE})|ERR_[A-Z_]{3,40}|HTTP \\d{3})\\b`, "g");
// What may be shown of a gap whatever is around it: these forms, and the names the factory gives things itself.
const UNIT = "ms|s|min|h|KB|MB|GB|seconds?|minutes?|hours?|days?";
const PLAIN = new RegExp(
  `^(?:\\d+(?:\\.\\d+)?\\s?(?:%|${UNIT})|\\$\\d{1,6}(?:\\.\\d+)?|\\d{4}-\\d\\d-\\d\\d(?:T[\\d:.]+Z?)?|\\d\\d:\\d\\d|E(?:${CODE})|ERR_[A-Z_]{3,40}|HTTP \\d{3})$`
);
// A bare number may be a door, a phone or somebody's name for a thing, and three with dots half an address. It's shown
// where the sentence counts or measures with it, and a version where it speaks of one.
const NUMBER = /^\d{1,6}(?:\.\d+)?$/;
const COUNTS = new RegExp(
  `^\\s?(?:%|(?:${UNIT}|times?|more|older|changed|tasks?|teams?|members?|merges?|commits?|files?|entr(?:y|ies)|controls?|requests?|documents?|threads?|tests?|turns?|steps?|problems?|failures?|things?)\\b)`
);
const NUMBERED = /(?:\$|\b(?:lease|form|exit|exited|code|status) )$/;
const VERSION = /^v?\d{1,2}\.\d{1,3}\.\d{1,4}$/;
const VERSIONED = /\b(?:Factory|factory|Code|Node|version|release|upgrade to|upgraded to|upgraded from|back on|stays on|runs|pins) $/;
// A sentence's own words must be enough to know it by.
const WORDS = 10;

export class OwnWords {
  private readonly byStart = new Map<string, string[][]>();
  private readonly open: string[][] = [];
  private readonly names: ReadonlySet<string>;

  // `names`: what a gap may hold as it is besides (the factory's roles, a check's id).
  constructor(templates: string[][], names: Iterable<string> = []) {
    this.names = new Set(names);
    for (const parts of templates) {
      if ((parts.join("").match(/[a-z]/gi) ?? []).length < WORDS) continue;
      const start = parts[0]?.slice(0, 4) ?? "";
      if (start.length === 4) this.byStart.set(start, [...(this.byStart.get(start) ?? []), parts]);
      else this.open.push(parts);
    }
  }

  // The line as the factory's sentence, or null when it isn't one.
  say(line: string, depth = 0): string | null {
    let best: { own: number; parts: string[]; gaps: string[] } | null = null;
    for (const parts of [...(this.byStart.get(line.slice(0, 4)) ?? []), ...this.open]) {
      const gaps = gapsOf(line, parts);
      const own = parts.join("").length;
      if (gaps && own > (best?.own ?? 0)) best = { own, parts, gaps };
    }
    if (!best) return null;
    const { parts, gaps } = best;
    return parts
      .map((part, i) => `${part}${i < gaps.length ? this.gap(gaps[i] as string, depth, { before: part, after: parts[i + 1] ?? "" }) : ""}`)
      .join("");
  }
  // Any text: the factory's sentence, or "…" with the codes of errors that are in it. `around`: the sentence it's in.
  gap(text: string, depth = 0, around = { before: "", after: "" }): string {
    if (text === "" || PLAIN.test(text) || this.names.has(text)) return text;
    if (NUMBER.test(text) && (COUNTS.test(around.after) || NUMBERED.test(around.before))) return text;
    if (VERSION.test(text) && VERSIONED.test(around.before)) return text;
    const said = depth < 3 ? this.say(text, depth + 1) : null;
    if (said) return said;
    const codes = [...new Set(text.match(CODES))];
    return codes.length ? `… (${codes.join(", ")})` : "…";
  }
}
// What's between a sentence's parts in a line, each part found in turn; null when it isn't that sentence.
function gapsOf(line: string, parts: string[]): string[] | null {
  const first = parts[0] as string;
  if (parts.length === 1) return line === first ? [] : null;
  const last = parts.at(-1) as string;
  if (!line.startsWith(first) || !line.endsWith(last) || line.length < first.length + last.length) return null;
  const end = line.length - last.length;
  const gaps: string[] = [];
  let at = first.length;
  for (const part of parts.slice(1, -1)) {
    const next = line.indexOf(part, at);
    if (next === -1 || next + part.length > end) return null;
    gaps.push(line.slice(at, next));
    at = next + part.length;
  }
  return [...gaps, line.slice(at, end)];
}

// Every sentence this factory's code has.
export function factoryWords(names: Iterable<string> = []): OwnWords {
  const dir = join(FACTORY_ROOT, "lib");
  const files = readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((name) => name.endsWith(".ts"));
  return new OwnWords(
    files.flatMap((name) => stringsIn(readFileSync(join(dir, name), "utf8"))),
    names
  );
}
