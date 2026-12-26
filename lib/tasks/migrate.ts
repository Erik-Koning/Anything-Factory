// Moving a team's task graph between stores (a6g task migrate): every task, request, stakeholder, closed cycle,
// control and decision, each keeping its id, into a store that has none of the team's yet, or only some of this same copy
// (it stopped half way). A file store moved from is marked, and opening it again is refused, so a team can't go on
// writing to two graphs.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { writeJson } from "../util.ts";
import { type Doc, Refused } from "./model.ts";
import type { Collection, Store } from "./store.ts";

export const COLLECTIONS = ["tasks", "requests", "stakeholders", "cycles", "controls", "decisions"] as const;
export type Counts = Record<(typeof COLLECTIONS)[number], number>;

// Where a file store says it moved to, if it did.
export const movedMark = (run: string): string => join(run, "tasks", ".moved.json");
export function movedTo(run: string): { to: string; at: string } | null {
  if (!existsSync(movedMark(run))) return null;
  try {
    return JSON.parse(readFileSync(movedMark(run), "utf8")) as { to: string; at: string };
  } catch {
    return { to: "another store", at: "" };
  }
}

// How many documents each collection holds.
export async function countsOf(store: Store): Promise<Counts> {
  const counts = {} as Counts;
  for (const name of COLLECTIONS) counts[name] = (await store[name].all()).length;
  return counts;
}

// A document as a copy of it has it: its version counts the writes in the store it's in, and a field that's undefined is
// one that isn't there.
const asCopied = ({ version: _version, ...fields }: Doc): unknown => JSON.parse(JSON.stringify(fields));

// Copies everything in `from` into `to`, and checks that it all arrived. `to` may hold nothing of the team's but what a
// copy that was cut short left: documents that are as they are in `from`.
export async function migrate(from: Store, to: Store): Promise<Counts> {
  const there = {} as Counts;
  const arrived = new Set<string>();
  const others: string[] = [];
  for (const name of COLLECTIONS) {
    const source = new Map((await (from[name] as Collection<Doc>).all()).map((doc) => [doc.id, doc]));
    const has = await (to[name] as Collection<Doc>).all();
    there[name] = has.length;
    for (const doc of has) {
      const same = source.get(doc.id);
      if (same && isDeepStrictEqual(asCopied(same), asCopied(doc))) arrived.add(`${name} ${doc.id}`);
      else others.push(`${name} ${doc.id}`);
    }
  }
  if (others.length) {
    const taken = COLLECTIONS.filter((name) => there[name] > 0).map((name) => `${name} (${there[name]})`);
    const more = others.length > 3 ? ` and ${others.length - 3} more` : "";
    throw new Refused(
      `the ${to.kind} store already has this team's ${taken.join(", ")}, and ${others.slice(0, 3).join(", ")}${more} ${others.length === 1 ? "isn't" : "aren't"} as ${others.length === 1 ? "it is" : "they are"} here; nothing was copied`
    );
  }
  for (const name of COLLECTIONS) {
    const target = to[name] as Collection<Doc>;
    for (const { id, version: _version, ...fields } of await (from[name] as Collection<Doc>).all())
      if (!arrived.has(`${name} ${id}`) && !(await target.createAs(id, fields)))
        throw new Refused(`${name} ${id} is taken in the ${to.kind} store; copying stopped there`);
  }
  // The form the data is in goes with it (lib/data.ts).
  const mark = await from.data.read();
  if (mark) await to.data.write(mark, await to.data.read());
  const copied = await countsOf(to);
  const expected = await countsOf(from);
  const short = COLLECTIONS.filter((name) => copied[name] !== expected[name]);
  if (short.length) throw new Refused(`the copy is short: ${short.map((name) => `${name} ${copied[name]} of ${expected[name]}`).join(", ")}`);
  return copied;
}

export const markMoved = (run: string, to: string): void => writeJson(movedMark(run), { to, at: new Date().toISOString() });
