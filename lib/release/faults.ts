// What's wrong in the live app (lib/release/intake.ts takes it in): one record a fault, however often it happens, in
// .a6g/run/state/faults, with how many, since when, and the release that was live when it began. A new one is looked
// into by the team's responder, who brings a test that shows it; the factory runs that test itself, on the code as it
// is, before the fault becomes a task, so what a builder is handed is known to fail and to say why. One nobody can show
// goes to the planner as it came.
import { existsSync, readdirSync } from "node:fs";
import { join, normalize } from "node:path";
import { isTest } from "../blast.ts";
import { stateDir } from "../paths.ts";
import { withoutPeople } from "../personal.ts";
import { withoutSecrets } from "../secrets.ts";
import { runStep, tailOf } from "../steps.ts";
import { addTask } from "../tasks/add.ts";
import type { Severity, Task } from "../tasks/model.ts";
import type { Store } from "../tasks/store.ts";
import { asData, plain, quoted } from "../untrusted.ts";
import { git, gitOk, hash, readJson, writeJson } from "../util.ts";
import type { Item } from "./items.ts";
import type { Place } from "./preview-jobs.ts";
import { readLive, releaseAt, releases, type Release } from "./record.ts";

// Who files what came back, in a task's history: nobody of the team.
export const RELEASE = "release";

export interface Fault {
  id: string;
  key: string;
  kind: "error" | "uptime";
  // new: to be looked into. filed: it's a task. fixed: the code as it is doesn't do it any more; the next release does it.
  state: "new" | "filed" | "fixed";
  title: string;
  place: string;
  body: string;
  count: number;
  first: string;
  last: string;
  // What was live when it began: the release that brought it, or one before it that nobody met it in.
  release: string | null;
  commit: string | null;
  task: string | null;
  // The commit that no longer does it, while it's no task.
  fixed?: string;
  // The fault it was before, when it came back after its fix was live.
  again?: string;
}

const dir = (home: string): string => join(stateDir(home), "faults");
const file = (home: string, id: string): string => join(dir(home), `${id}.json`);
export const readFault = (home: string, id: string): Fault | null => (/^f\d{1,6}$/.test(id) ? readJson<Fault | null>(file(home, id), null) : null);
export const saveFault = (home: string, fault: Fault): Fault => {
  writeJson(file(home, fault.id), fault);
  return fault;
};
export const faults = (home: string): Fault[] =>
  existsSync(dir(home))
    ? readdirSync(dir(home))
        .filter((name) => /^f\d+\.json$/.test(name))
        .flatMap((name) => readFault(home, name.replace(".json", "")) ?? [])
        .sort((a, b) => Number(a.id.slice(1)) - Number(b.id.slice(1)))
    : [];

// The same fault says the same thing with other numbers and other people in it, at another line of the same file, which a
// build may have given another name. What's quoted is mostly somebody's; but which property, or which table, is the fault.
const WHICH =
  /\b(?:reading|setting|evaluating|property|properties|attribute|column|table|relation|module|function|method|key|field|variable|import|export|class|index|constraint|type|enum|file|package|named?)\s*$/i;
const QUOTED = /(?<![\p{L}\p{N}])(["'`])((?:(?!\1).)*?)\1(?![\p{L}\p{N}])/gu;
// What a bundler puts in a file's name: eight or more characters no word has.
const BUILT = /[-.]([\w-]{8,24})(?=\.(?:[cm]?js|css|map)\b)/g;
const isHash = (text: string): boolean => /[\d_]/.test(text) || (text.match(/[A-Z]/g) ?? []).length > 1;
const SOMEONE =
  /(\b(?:for|by|of|from|to|user|customer|account|member|owner)\s)(?:\p{L}+[._-]\p{L}+(?![\p{L}\p{N}_./(-])|\p{Lu}[\p{L}'’-]+(?:\s\p{Lu}[\p{L}'’-]+)+)/gu;
const same = (text: string): string =>
  text
    .replace(BUILT, (found, name: string) => (isHash(name) ? "-#" : found))
    .replace(QUOTED, (_found, _quote, inside: string, at: number) => (WHICH.test(text.slice(Math.max(0, at - 20), at)) ? inside : "«»"))
    .replace(SOMEONE, "$1«»")
    .replace(/\b0x[0-9a-f]+\b|\b[0-9a-f]{7,}\b|\d+/gi, "#")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
export const keyOf = (item: Pick<Item, "kind" | "title" | "place" | "group">): string =>
  (item.group ?? hash(item.kind, same(item.title), same(item.place))).slice(0, 24);

// The release an item came from: the one it names, by its number or its commit, else the one that was live then.
export function broughtBy(all: Release[], item: Pick<Item, "at" | "release">): Release | null {
  const named = item.release ?? "";
  const commits = named.match(/[0-9a-f]{7,40}/g) ?? [];
  return all.findLast((r) => r.id === named || commits.some((c) => r.commit.startsWith(c))) ?? releaseAt(all, item.at);
}

const DAY = 86_400_000;
// Whether a fault that comes again is a new one: its fix was live when it did. Until then it's the old one, still there.
function cameBack(home: string, fault: Pick<Fault, "state" | "fixed">, task: Task | null, item: Pick<Item, "at" | "release">, all: Release[]): boolean {
  const fix = fault.state === "fixed" ? (fault.fixed ?? null) : task?.status === "done" ? task.sha : null;
  if (!fix) return false;
  const from = broughtBy(all, item);
  if (from) return gitOk(home, "merge-base", "--is-ancestor", fix, from.commit);
  // Nobody told the factory what's live, so a day is taken to be long enough for a fix to be there.
  const done = task?.history.findLast((e) => e.to === "done")?.at;
  return done !== undefined && Date.parse(item.at) > Date.parse(done) + DAY;
}

// Counts an item on its fault, or makes one. `room`: whether there's room for a new one now; null when there isn't.
export async function takeFault(home: string, item: Item, store: Store, room: boolean): Promise<{ id: string; fresh: boolean } | null> {
  const known = faults(home);
  const key = keyOf(item);
  const was = known.findLast((f) => f.key === key);
  const all = releases(home);
  const back = was ? cameBack(home, was, was.task ? await store.tasks.get(was.task) : null, item, all) : false;
  if (was && !back) {
    saveFault(home, {
      ...was,
      count: Math.max(was.count + item.count, item.total ?? 0),
      first: item.at < was.first ? item.at : was.first,
      last: item.at > was.last ? item.at : was.last,
    });
    return { id: was.id, fresh: false };
  }
  if (!room) return null;
  const from = broughtBy(all, item);
  const id = `f${Math.max(0, ...known.map((f) => Number(f.id.slice(1)))) + 1}`;
  saveFault(home, {
    id,
    key,
    kind: item.kind === "uptime" ? "uptime" : "error",
    state: "new",
    title: item.title,
    place: item.place,
    body: item.body,
    count: item.total ?? item.count,
    first: item.at,
    last: item.at,
    release: from?.id ?? null,
    commit: from?.commit ?? readLive(home)?.commit ?? null,
    task: null,
    ...(was ? { again: was.id } : {}),
  });
  return { id, fresh: true };
}

const day = (at: string): string => at.slice(0, 16).replace("T", " ");
// A fault in words: what's the factory's own, then the app's own words, fenced.
export function faultWords(home: string, f: Fault): string[] {
  const from = f.release ? readJson<Release | null>(join(stateDir(home), "releases", `${f.release}.json`), null) : null;
  return [
    `${f.kind === "uptime" ? "The live app was down or not well" : "An error in the live app"}: ${f.count === 1 ? `once, at ${day(f.first)}` : `${f.count} times, from ${day(f.first)} to ${day(f.last)}`}.`,
    from
      ? `It began while release ${from.id} (${from.commit.slice(0, 9)}) was live. In that release: ${from.tasks.map((t) => `#${t.id} ${t.title}`).join("; ") || "no task"}.`
      : "Which release brought it isn't known.",
    ...(f.again ? [`It's ${f.again} again, after its fix was live.`] : []),
    ...asData("the live app's", f.title, [f.place ? `Where: ${f.place}` : "", f.body].filter(Boolean).join("\n\n")),
  ];
}
export const FAULT_STATE: Record<Fault["state"], string> = {
  new: "to be looked into",
  filed: "a task",
  fixed: "fixed in the code, and waits for a release",
};

export interface Shown {
  path: string;
  test: string;
  run: string;
  says: string;
}
// The task a fault is already: filed by a run that was cut off before it could say so, or by the machine that led before
// this one, which counted its faults by itself, so its number says nothing here and what it's of does. Not one whose fix
// was live when it came again.
async function filedAs(home: string, f: Fault, store: Store): Promise<Task | null> {
  // Before the mark said what it's of it said the number, which holds on the machine that gave it: there the task has the
  // fault's own words too.
  const numbered = (t: Task): boolean => t.body.includes(`(a6g: fault:${f.id})`) && t.body.includes(`│ ${plain(f.title)}\n`);
  const task = (await store.tasks.all()).findLast((t) => t.body.includes(markOf(f)) || numbered(t)) ?? null;
  return task && !cameBack(home, { state: "filed" }, task, { at: f.last, ...(f.release ? { release: f.release } : {}) }, releases(home)) ? task : null;
}
const markOf = (f: Fault): string => `(a6g: fault:${f.key})`;

// Makes a fault a task, once: with the test that shows it, or with what was tried.
export async function fileFault(
  home: string,
  team: string,
  id: string,
  store: Store,
  { severity, shown, tried, by }: { severity?: Severity; shown?: Shown; tried?: string; by?: string }
): Promise<string> {
  const f = readFault(home, id);
  if (!f) throw new Error(`no fault ${id}`);
  const there = await filedAs(home, f, store);
  const fence = "`".repeat(Math.max(3, ...(shown?.test.match(/`+/g) ?? []).map((run) => run.length + 1)));
  const body = [
    ...faultWords(home, f),
    ...(shown
      ? [
          "",
          `The ${by ?? "responder"} brought a test that shows it, and the factory ran it: it fails on the code as it is, and says "${shown.says}". Put it at \`${shown.path}\`, run it with \`${shown.run}\`, and hand in the fix with it passing.`,
          "",
          fence,
          shown.test.trimEnd(),
          fence,
        ]
      : ["", tried ? `Nobody could make it happen: ${tried}` : "Nobody has made it happen yet: a fix starts with a test that shows it."]),
    "",
    markOf(f),
  ].join("\n");
  const task =
    there ??
    (await addTask(
      store,
      team,
      { title: `Live: ${quoted(f.title, 120)}`, kind: "bug", severity: severity ?? (f.kind === "uptime" ? "blocker" : "major"), body, area: null },
      RELEASE
    ));
  saveFault(home, { ...f, state: "filed", task: task.id });
  return task.id;
}

const RUN_MIN = 3;
// Whether a test shows a fault, by running it: on the code as it is, where it has to fail and say so, and not say it
// without the test. One that passes there and fails on what's live is fixed already.
export async function tryTest(
  place: Place,
  f: Fault,
  shown: Shown
): Promise<{ shows: true } | { shows: false; why: string } | { shows: false; fixed: string }> {
  const { home, team } = place;
  const path = normalize(shown.path);
  if (path.startsWith("..") || path.startsWith("/") || path.startsWith("."))
    return { shows: false, why: "--test-path is where it goes in the repository" };
  if (!isTest(path)) return { shows: false, why: `${path} isn't where a test goes, by its name or its folder` };
  if (shown.says.trim().length < 4) return { shows: false, why: "--says is what the test prints when the fault is there, four characters at least" };
  if (withoutSecrets(shown.test) !== shown.test) return { shows: false, why: "the test holds what looks like a live key" };
  if (withoutPeople(shown.test).includes("[a card number]"))
    return { shows: false, why: "the test holds what looks like a real card number: make one up" };
  const tip = git(home, "rev-parse", team.branch);
  const at = async (sha: string, files: Record<string, string>): Promise<{ failed: boolean; said: boolean; out: string }> => {
    const ran = await runStep(home, { run: shown.run, network: [], timeLimitMin: RUN_MIN, gives: "note" }, { sha, files, place });
    if (ran.why) return { failed: false, said: false, out: ran.why };
    const out = withoutSecrets(ran.out);
    if (ran.timedOut) return { failed: false, said: false, out: `it ran past ${RUN_MIN} minutes` };
    // 126 and 127: there was no such command to run.
    return {
      failed: ran.code !== 0 && ran.code !== 126 && ran.code !== 127,
      said: out.includes(shown.says),
      out: `exit ${ran.code}: ${tailOf(out) || "it said nothing"}`,
    };
  };
  const now = await at(tip, { [path]: shown.test });
  if (now.failed && now.said) {
    const without = await at(tip, {});
    return without.failed && without.said
      ? { shows: false, why: `the command says "${shown.says}" without your test too, so it isn't the test that shows it` }
      : { shows: true };
  }
  if (now.failed) return { shows: false, why: `it fails, but doesn't say "${shown.says}": ${now.out}` };
  if (f.commit && f.commit !== tip && gitOk(home, "cat-file", "-e", `${f.commit}^{commit}`)) {
    const live = await at(f.commit, { [path]: shown.test });
    if (live.failed && live.said) return { shows: false, fixed: tip };
  }
  return { shows: false, why: `it doesn't fail on ${team.branch}, so it doesn't show the fault: ${now.out}` };
}
