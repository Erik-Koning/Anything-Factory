// A task's acceptance criteria (a6g task add "…" --criterion "…"), and whether a test proves each: the test carries the
// criterion's tag, @criterion-<task>-<n>, in its title or among its tags. One in the end-to-end suite counts once it
// passed in the newest run; one anywhere else (a unit test) counts by being there, since the gate runs those before
// every merge.
//
// And the tests that prove nothing whatever their tags say: a static read of the suite's files for tests with no
// assertion in them (hollowTests), since a test that only clicks passes on an app that's wrong.
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { namedTest } from "./blast.ts";
import { CODE, holdsJourneyTest, importsRunner, inTestFolder, SUITE_MENTIONS, withoutComments } from "./commands/harness.ts";
import { textIn } from "./inside.ts";
import { checks, passed, type SuiteRecord } from "./suite.ts";
import type { Task } from "./tasks/model.ts";

export const criterionTag = (task: string, n: number): string => `@criterion-${task}-${n}`;
export const CRITERIA_MOST = 20;

// The criteria given on the command line, or why they can't be a task's. "none" takes them all off.
export function criteriaFrom(given: string[]): string[] | string {
  const criteria = given.map((text) => text.trim()).filter(Boolean);
  if (criteria.length === 1 && criteria[0] === "none") return [];
  if (!criteria.length) return 'say what must be true: --criterion "a total that doesn\'t match is refused", once for each';
  if (criteria.length > CRITERIA_MOST) return `at most ${CRITERIA_MOST} criteria: a task with more is several tasks`;
  const long = criteria.find((text) => text.length > 300);
  return long ? `a criterion is one thing a test can show, in a line: ${long.slice(0, 60)}…` : criteria;
}

export interface Criterion {
  task: string;
  n: number;
  text: string;
  // Why no test shows it, or null when one does.
  missing: string | null;
}
// Every criterion of the tasks given, against the newest run of the suite and the tags found in the repository's other
// test files.
export function criteriaNow(tasks: Task[], latest: SuiteRecord | null, elsewhere: Set<string>): Criterion[] {
  return tasks.flatMap((task) =>
    (task.criteria ?? []).map((text, i) => {
      const tag = criterionTag(task.id, i + 1);
      const specs = latest?.ran ? latest.specs.filter((spec) => spec.tags.includes(tag)) : [];
      const failing = specs.find((spec) => !passed(spec));
      const missing = failing
        ? `its test doesn't pass: ${failing.title}${checks(failing) ? "" : ` (${failing.outcome === "excused" ? "expected to fail" : "skipped"})`}`
        : specs.length || elsewhere.has(tag)
          ? null
          : `no test is tagged ${tag}`;
      return { task: task.id, n: i + 1, text, missing };
    })
  );
}

// What a checkout's test files hold: the suite's own (its specs and the helpers beside them), and the criteria tagged in
// any other test. `ran` names the files the newest run had tests in: a spec that gets its test from the suite's own
// fixtures doesn't name Playwright.
export const TAGGED = /@criterion-\d+-\d+\b/g;
export function readTests(dir: string, ran: string[] = []): { suite: { path: string; text: string }[]; elsewhere: Set<string> } {
  const git = (...args: string[]): string[] => {
    const out = spawnSync("git", args, { cwd: dir, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    return (out.stdout ?? "").split("\0").filter(Boolean);
  };
  const files = git("ls-files", "-z", "--cached", "--others", "--exclude-standard").filter((path) => CODE.test(path));
  // A test nobody committed shows nothing of the commit.
  const tracked = new Set(git("ls-files", "-z"));
  const mentions = new Set(git("grep", "-l", "-z", "-I", "--untracked", "-F", ...["@criterion-", ...SUITE_MENTIONS].flatMap((word) => ["-e", word])));
  const read = (path: string): string => {
    try {
      return textIn(dir, join(dir, path));
    } catch {
      return "";
    }
  };
  const texts = new Map([...mentions].map((path) => [path, read(path)]));
  const ours = new Set(
    files.filter((path) => ran.includes(path) || holdsJourneyTest(path, texts.get(path) ?? null) || importsRunner(texts.get(path) ?? null))
  );
  const folders = [...new Set([...ours].filter((path) => namedTest(path) || ran.includes(path)).map(dirname))].filter((folder) => folder !== ".");
  const suite = files.filter((path) => ours.has(path) || folders.some((folder) => path.startsWith(`${folder}/`)));
  // A tag shows its criterion from a test that runs and asserts something: not from a comment, a note beside the tests,
  // or a test that's skipped or still to be written.
  const others = files.filter((path) => tracked.has(path) && !suite.includes(path) && (namedTest(path) || inTestFolder(path)));
  const tagged = others.some((path) => texts.get(path)?.includes("@criterion-"));
  // Another language's tests are read by the lines around the tag, which a comment above the test may hold there.
  const foreign = [...texts].flatMap(([path, text]) =>
    OTHER_CODE.test(path) && tracked.has(path) && (namedTest(path) || inTestFolder(path)) ? foreignTags(text) : []
  );
  const elsewhere = tagged ? liveTags(others.map((path) => ({ path, text: texts.get(path) ?? read(path) }))) : new Set<string>();
  for (const tag of foreign) elsewhere.add(tag);
  return { suite: suite.map((path) => ({ path, text: texts.get(path) ?? read(path) })), elsewhere };
}

// --- Tests that assert nothing ---------------------------------------------------------------------------------------

export interface HollowTest {
  path: string;
  line: number;
  title: string;
}

// A source without its comments, its strings' contents blanked and nothing moved, so what's in a string is never read
// as code and a bracket in one closes nothing.
function bare(source: string): string {
  let out = "";
  let quote = "";
  for (let i = 0; i < source.length; i++) {
    const c = source[i] ?? "";
    if (!quote) {
      if (c === '"' || c === "'" || c === "`") quote = c;
      out += c;
    } else if (c === "\\") {
      out += "  ";
      i++;
    } else if (c === quote || (c === "\n" && quote !== "`")) {
      quote = "";
      out += c;
    } else out += c === "\n" ? c : " ";
  }
  return out;
}
// Where the bracket opened at `at` closes; the end of the text when it doesn't.
function closes(text: string, at: number): number {
  let depth = 0;
  for (let i = at; i < text.length; i++) {
    const c = text[i] ?? "";
    if ("([{".includes(c)) depth++;
    else if (")]}".includes(c) && --depth === 0) return i;
  }
  return text.length;
}

// What checks something: an assertion, or a wait that fails when what it waits for never comes. A helper named for it
// (expectPaid, assertTotal) is taken at its word. An expect of a value written there (expect(true)) checks nothing.
const ASSERTS = /\b(?:expect|assert|verify|should)\w*(?:\.\w+)*\s*\(|\.waitFor(?:URL|Selector|Response|Request|Event|Function)?\s*\(/;
const EMPTY = /\bexpect(?:\.\w+)*\s*\(\s*(?:true|false|null|undefined|\d+|(["'`]) *\1)\s*\)/g;
const callsOne = (text: string, names: Set<string>): boolean =>
  [...text.matchAll(/\b([A-Za-z_$][\w$]*)\s*\(/g)].some((match) => names.has(match[1] ?? ""));
const WORDS = new Set(["if", "for", "while", "switch", "catch", "function", "return", "test", "it", "async", "await"]);

// The functions and methods of a file, by name, each with the text of its body.
function functionsOf(text: string): { name: string; body: string }[] {
  const found: { name: string; body: string }[] = [];
  const named =
    /\bfunction\s*\*?\s*([\w$]+)\s*(?:<[^>(]*>)?\s*\(|\b([\w$]+)\s*(?::[^=;\n]+)?[=:]\s*(?:async\s*)?(?:function\s*)?\(|^\s*(?:(?:public|private|protected|static|async)\s+)*([\w$]+)\s*\(/gm;
  for (const match of text.matchAll(named)) {
    const name = match[1] ?? match[2] ?? match[3] ?? "";
    if (!name || WORDS.has(name)) continue;
    const after = closes(text, match.index + match[0].length - 1) + 1;
    // Its body comes after a return type and an arrow, before anything else ends the line.
    const head = /^\s*(?::\s*(?:\{[^}]*\}|(?:[^={;<]|<(?:[^<>]|<[^<>]*>)*>)*)\s*)?(?:=>\s*)?/.exec(text.slice(after, after + 300))?.[0] ?? "";
    const start = after + head.length;
    if (text[start] === "{") found.push({ name, body: text.slice(start, closes(text, start) + 1) });
    else if (head.includes("=>")) found.push({ name, body: text.slice(start, text.indexOf(";", start) < 0 ? undefined : text.indexOf(";", start)) });
  }
  return found;
}

// The files as they're read for tests, and the functions in them that assert, by name, through as many as it takes.
function readFor(files: { path: string; text: string }[]): { read: { path: string; source: string; code: string }[]; asserting: Set<string> } {
  const read = files.map(({ path, text }) => {
    const source = withoutComments(text);
    return { path, source, code: bare(source).replace(EMPTY, (match) => " ".repeat(match.length)) };
  });
  const functions = read.flatMap(({ code }) => functionsOf(code));
  const asserting = new Set<string>();
  for (let before = -1; before !== asserting.size;) {
    before = asserting.size;
    for (const { name, body } of functions) if (!asserting.has(name) && (ASSERTS.test(body) || callsOne(body, asserting))) asserting.add(name);
  }
  return { read, asserting };
}

// The calls that make a test or a group of them, each with where it starts and ends, and whether it's left out: skipped,
// still to be written, or expected to fail (by a word on the call, or an option that says so outright).
interface Call {
  group: boolean;
  out: boolean;
  start: number;
  // Where its function's body starts, past the title: what's before it is the test's own words.
  body: number;
  end: number;
}
const LEFT_OUT = /\.(?:skip|todo|fixme|fail|fails|failing)\b/;
function callsOf(code: string): Call[] {
  const found: Call[] = [];
  for (const match of code.matchAll(/(?<![.\w$])(x?)(test|it|specify|describe|suite|context)((?:\.\w+)*)\s*\(/g)) {
    let open = match.index + match[0].length - 1;
    let end = closes(code, open);
    // test.each(rows)("title", …): the test is the second call.
    if (/\.(?:each|for)$/.test(match[3] ?? "") && /^\s*\(/.test(code.slice(end + 1))) {
      open = code.indexOf("(", end + 1);
      end = closes(code, open);
    }
    const inside = code.slice(open + 1, end);
    const at = /=>|\bfunction\b/.exec(inside)?.index;
    const words = at === undefined ? inside : inside.slice(0, at);
    found.push({
      group: ["describe", "suite", "context"].includes(match[2] ?? ""),
      out: Boolean(match[1]) || LEFT_OUT.test(match[3] ?? "") || at === undefined || /\b(?:skip|todo)\s*:\s*(?:true\b|["'`])/.test(words),
      start: match.index,
      body: at === undefined ? end : open + 1 + at,
      end,
    });
  }
  return found;
}
// The criteria tagged on tests that run and assert something, in files that aren't the suite's. A tag on a group is
// shown by any such test in it.
function liveTags(files: { path: string; text: string }[]): Set<string> {
  const { read, asserting } = readFor(files);
  const tags = new Set<string>();
  for (const { source, code } of read) {
    if (!source.includes("@criterion-")) continue;
    const calls = callsOf(code);
    const inside = (call: Call, at: number): boolean => call.start <= at && at <= call.end;
    const live = calls.filter((call) => {
      if (call.group || call.out || calls.some((other) => other !== call && other.out && inside(other, call.start))) return false;
      const body = code.slice(call.body, call.end);
      return ASSERTS.test(body) || callsOne(body, asserting);
    });
    for (const match of source.matchAll(TAGGED)) {
      const around = calls.filter((call) => inside(call, match.index));
      const group = around.filter((call) => call.group && match.index < call.body);
      if (live.some((call) => around.includes(call) || group.some((g) => inside(g, call.start)))) tags.add(match[0]);
    }
  }
  return tags;
}

// test, it, and the tests a suite makes of its own fixtures: const memberTest = base.extend({ … }).
function testCalls(code: string): RegExpExecArray[] {
  const own = [...code.matchAll(/\b(?:const|let)\s+([\w$]+)\s*=\s*[\w$.]+\.extend\b/g)].map((match) => match[1] ?? "");
  const tests = new RegExp(
    String.raw`(?<![.\w$])(?:${["test", "it", ...own].map((name) => name.replaceAll("$", String.raw`\$`)).join("|")})(?:\.only)?\s*\(`,
    "g"
  );
  return [...code.matchAll(tests)];
}
const OTHER_CODE = /\.(?:py|rb|go|rs|java|kt|cs|php|exs?|swift|scala|dart)$/;
const OTHER_ASSERTS = /\b(?:assert|expect|should|require|verify|raises)|\bt\.(?:Error|Fatal)/i;
const OTHER_OUT = /\b(?:skip|skipped|skipif|xfail|todo|pending|ignore|disabled)\b/i;
function foreignTags(text: string): string[] {
  const lines = text.split("\n");
  return lines.flatMap((line, i) => {
    const tags = line.match(TAGGED) ?? [];
    if (!tags.length || OTHER_OUT.test(lines.slice(Math.max(0, i - 4), i + 4).join("\n"))) return [];
    const next = lines.findIndex((other, j) => j > i && /@criterion-\d+-\d+/.test(other));
    return OTHER_ASSERTS.test(lines.slice(i + 1, Math.min(next < 0 ? lines.length : next, i + 60)).join("\n")) ? tags : [];
  });
}

// How many tests the files hold, by reading them.
export const testsIn = (files: { path: string; text: string }[]): number => readFor(files).read.reduce((sum, { code }) => sum + testCalls(code).length, 0);

// The tests in the suite's files that assert nothing, helpers followed by name through all of them: a test that calls
// a function which asserts isn't one. What can't be told (a test whose body is somewhere else) is left alone.
export function hollowTests(files: { path: string; text: string }[]): HollowTest[] {
  const { read, asserting } = readFor(files);
  const found: HollowTest[] = [];
  for (const { path, source, code } of read) {
    for (const match of testCalls(code)) {
      const open = match.index + match[0].length - 1;
      const end = closes(code, open);
      const body = code.slice(open + 1, end);
      const title = /^\s*(["'`])((?:\\.|(?!\1).)*)\1/s.exec(source.slice(open + 1, end))?.[2];
      if (title === undefined || !/=>|\bfunction\b/.test(body)) continue;
      if (ASSERTS.test(body) || callsOne(body, asserting)) continue;
      found.push({ path, line: source.slice(0, match.index).split("\n").length, title });
    }
  }
  return found;
}
