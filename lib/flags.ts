// Feature flags: work that's merged and not shown yet. A flag nobody takes out is a second app inside the first, so each
// is listed in .a6g/flags.json with the task it's for, what it hides and the day it must be gone, and one past its day is
// filed as a chore. How the app reads a flag is the app's own; there's no service here.
//
//   { "flags": { "new-checkout": { "task": "12", "hides": "the new checkout", "until": "2027-02-01" } } }
//
// The operator starts the file ({ "flags": {} }), and with it the rule. From then on it's the team's own list: whoever
// builds something behind a flag lists it on the same branch, where the reviewer sees it. Without the file nothing here
// happens, and nobody of the team may make one.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { textIn } from "./inside.ts";
import { addTask } from "./tasks/add.ts";
import type { Store } from "./tasks/store.ts";
import { git, gitOk } from "./util.ts";

export const FLAGS_FILE = ".a6g/flags.json";
// As far ahead as a flag may be promised to go.
export const FLAG_DAYS = 180;

export interface Flag {
  name: string;
  task: string;
  hides: string;
  until: string;
}
const NAME = /^[A-Za-z][\w.-]{1,60}$/;
const isDay = (text: string): boolean => /^\d{4}-\d{2}-\d{2}$/.test(text) && new Date(`${text}T00:00:00Z`).toISOString().startsWith(text);
const dayOf = (now: number): string => new Date(now).toLocaleDateString("sv-SE");

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
// `before`: the list a branch started from. What it adds or moves goes no further than FLAG_DAYS from `now`.
export function readFlags(text: string, { before, now = Date.now() }: { before?: Flag[]; now?: number } = {}): { flags: Flag[]; problems: string[] } {
  const problems: string[] = [];
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    return { flags: [], problems: [`not valid JSON: ${(error as Error).message}`] };
  }
  if (!isObject(raw) || !isObject(raw["flags"])) return { flags: [], problems: ['an object with "flags": { "<name>": { "task", "hides", "until" } }'] };
  for (const key of Object.keys(raw)) if (key !== "$schema" && key !== "flags") problems.push(`${key}: not a setting (flags)`);
  const last = dayOf(now + FLAG_DAYS * 86_400_000);
  const flags = Object.entries(raw["flags"]).flatMap(([name, value]): Flag[] => {
    const at = `flags.${name}`;
    const wrong = problems.length;
    if (!NAME.test(name)) problems.push(`${at}: a name of letters, digits, dots, dashes and underscores`);
    if (!isObject(value)) {
      problems.push(`${at}: an object with task, hides and until`);
      return [];
    }
    for (const key of Object.keys(value)) if (!["task", "hides", "until"].includes(key)) problems.push(`${at}.${key}: not a setting (task, hides, until)`);
    const { task, hides, until } = value;
    if (typeof task !== "string" || !/^[1-9]\d*$/.test(task)) problems.push(`${at}.task: the task it's for, like "12"`);
    if (typeof hides !== "string" || !hides.trim() || hides.length > 300) problems.push(`${at}.hides: what people don't see while it's off, in a line`);
    if (typeof until !== "string" || !isDay(until)) problems.push(`${at}.until: the day it must be gone, like "2027-02-01"`);
    else if (before && until > last && before.find((f) => f.name === name)?.until !== until)
      problems.push(`${at}.until: ${FLAG_DAYS} days ahead at most (${last})`);
    return problems.length > wrong ? [] : [{ name, task: task as string, hides: (hides as string).trim(), until: until as string }];
  });
  return { flags, problems };
}
// The team's list as it's checked out, or as a commit has it; null without one.
export function flagsOf(home: string, ref?: string): { flags: Flag[]; problems: string[] } | null {
  if (ref) return gitOk(home, "cat-file", "-e", `${ref}:${FLAGS_FILE}`) ? readFlags(git(home, "show", `${ref}:${FLAGS_FILE}`)) : null;
  const file = join(home, FLAGS_FILE);
  return existsSync(file) ? readFlags(textIn(home, file)) : null;
}
export const overdue = (flags: Flag[], now = Date.now()): Flag[] => flags.filter((f) => f.until < dayOf(now));

// The files a flag is named in, at a commit.
function namedIn(home: string, ref: string, name: string): string[] {
  try {
    return execFileSync("git", ["grep", "-l", "-w", "-F", "-z", "-e", name, ref, "--", ".", `:!${FLAGS_FILE}`], {
      cwd: home,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    })
      .split("\0")
      .filter(Boolean)
      .map((path) => path.slice(ref.length + 1));
  } catch {
    return [];
  }
}
// Files a chore for each flag that's past its day, once for each day it was promised by: from the list that's merged,
// whatever lies in the checkout.
export async function fileFlags(home: string, team: { name: string; branch: string }, store: Store, now = Date.now()): Promise<string> {
  const read = flagsOf(home, team.branch);
  if (!read) return "nothing to do: the team lists no flags";
  if (read.problems.length) return `failed: ${FLAGS_FILE}: ${read.problems.slice(0, 3).join("; ")}`;
  const all = await store.tasks.all();
  const filed: string[] = [];
  for (const f of overdue(read.flags, now)) {
    const mark = `(a6g: flag:${f.name}:${f.until})`;
    if (all.some((t) => t.body.includes(mark))) continue;
    const files = namedIn(home, team.branch, f.name);
    const owner = all.find((t) => t.id === f.task);
    const body = [
      `The flag \`${f.name}\` hides ${f.hides}. It was to be gone by ${f.until}. It's for #${f.task}${owner ? ` (${owner.title}), which is ${owner.status}` : ", which isn't in the graph"}.`,
      files.length
        ? `Keep what it hides and take the flag out, or take both out; either way it leaves the code and ${FLAGS_FILE}. It's named in: ${files.slice(0, 20).join(", ")}${files.length > 20 ? ` and ${files.length - 20} more` : ""}.`
        : `Nothing in the code names it any more: take it off ${FLAGS_FILE}.`,
      "If it has to stay, say why on this task, and give it another day in the list.",
      mark,
    ].join("\n\n");
    filed.push((await addTask(store, team.name, { title: `Take out the flag ${f.name}`, kind: "chore", body }, "upkeep")).id);
  }
  return filed.length ? `filed ${filed.map((id) => `#${id}`).join(" ")}` : "no flag is past its day";
}
