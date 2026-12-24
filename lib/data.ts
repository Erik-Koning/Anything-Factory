// The form a team's stored data is in, and how it moves to a later one, so that an upgrade can be undone.
//
// The form has a number, kept beside the data (run folder data.json, or one document per team in Mongo's "data"), and a
// factory has the number it writes (package.json a6g.data). A store that says nothing is in the first form. A release
// that wants another form adds a step to lib/data-steps.ts, and a step only ever adds: the release before must go on
// working with what it leaves, since a team may go back to it (a6g upgrade <team> --back), and another machine of the
// team's may not have moved yet. What a step makes useless is dropped by a step of a later release, which says so by
// its `oldest`. A factory older than that refuses the store, rather than misread it.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type FactoryPackage, PACKAGE, versionDir } from "./paths.ts";
import { Refused } from "./tasks/model.ts";
import { COLLECTIONS, countsOf } from "./tasks/migrate.ts";
import type { DataMark, DataStore } from "./tasks/data.ts";
import type { Store } from "./tasks/store.ts";

export interface DataStep {
  // The form it moves the data to, from the one before.
  to: number;
  // What it does, for the operator.
  what: string;
  // The oldest form whose factory still works with the data afterwards: lower than `to`, always.
  oldest: number;
  // Does it, and answers how many documents it changed. The team may be at work meanwhile, so each document is changed
  // through store.ts's update(), and it may be stopped half way and run again, so one already done is passed over.
  run(store: Store): Promise<number>;
}

const FIRST: DataMark = { version: 1, oldest: 1, steps: [] };
export const FACTORY_DATA = PACKAGE.a6g.data ?? 1;
// The form an installed release writes, from its own package.json.
export function dataOf(version: string): number {
  return (JSON.parse(readFileSync(join(versionDir(version), "package.json"), "utf8")) as Partial<FactoryPackage>).a6g?.data ?? 1;
}
export const markOf = async (data: DataStore): Promise<DataMark> => (await data.read()) ?? FIRST;

// Refuses data that a factory writing `form` would misread.
export function readable(mark: DataMark, form: number, who: string): void {
  if (mark.oldest <= form) return;
  const last = mark.steps.at(-1);
  throw new Refused(
    `this team's data is in form ${mark.version}${last ? ` since ${last.at.slice(0, 10)}, when factory ${last.factory} moved it there` : ""}, and ${who} reads form ${form}: it needs a factory of form ${mark.oldest} or later (a6g versions)`
  );
}

export const stepsDue = (mark: DataMark, steps: readonly DataStep[], form: number): DataStep[] =>
  steps.filter((step) => step.to > mark.version && step.to <= form).sort((a, b) => a.to - b.to);

// Runs the steps that are due, one after another, each noted once it's done.
export async function moveForward(
  store: Store,
  steps: readonly DataStep[],
  { form, by, log = () => {} }: { form: number; by: { factory: string; machine: string }; log?(text: string): void }
): Promise<DataMark> {
  for (;;) {
    const was = await store.data.read();
    const mark = was ?? FIRST;
    const step = stepsDue(mark, steps, form)[0];
    if (!step) return mark;
    if (step.to !== mark.version + 1) throw new Error(`no step takes the data from form ${mark.version} to ${mark.version + 1}`);
    const changed = await step.run(store);
    const next: DataMark = {
      version: step.to,
      oldest: Math.max(mark.oldest, step.oldest),
      steps: [...mark.steps, { to: step.to, what: step.what, changed, at: new Date().toISOString(), ...by }],
    };
    if (!(await store.data.write(next, was)))
      throw new Refused("another machine is moving this team's data at the same moment: run this again once it's done");
    log(`its data is in form ${step.to}: ${step.what} (${changed} changed)`);
  }
}

// A team that has stored nothing yet starts in this factory's form: its steps have nothing to do, and an older factory
// is still told.
export async function startIn(store: Store, steps: readonly DataStep[], form: number): Promise<void> {
  if (form === 1 || (await store.data.read())) return;
  const counts = await countsOf(store);
  if (COLLECTIONS.some((name) => counts[name] > 0)) return;
  await store.data.write({ version: form, oldest: Math.max(1, ...steps.filter((step) => step.to <= form).map((step) => step.oldest)), steps: [] }, null);
}
