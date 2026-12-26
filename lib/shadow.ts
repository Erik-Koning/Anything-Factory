// Shadow mode's report: beside each thing code wrote down that it would have done, whether the team did it, and how much
// later. The evidence a team turns a hand-off over on (a6g dispatch report).
import type { LedgerEntry } from "./dispatch.ts";
import { quantile } from "./replay.ts";
import type { Task } from "./tasks/model.ts";

export interface ShadowRow {
  handoff: string;
  would: number;
  followed: number;
  // Minutes from when code would have acted to when what it would have led to was done.
  delays: number[];
  missed: string[];
}
export const median = (n: number[]): number => {
  const sorted = [...n].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? (sorted[mid] ?? 0) : ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
};

// When the team did what a key names, from the task's own history; null when it hasn't.
export function followedAt(entry: Pick<LedgerEntry, "key" | "at" | "sha">, t: Task): string | null {
  const [kind] = entry.key.split(":");
  const after = t.history.filter((e) => e.at >= entry.at);
  const found = {
    review: after.find((e) => e.what === "review approved" || (e.from === "review" && ["approved", "blocked"].includes(e.to ?? ""))),
    security: after.find((e) => e.what === "security passed" || (e.from === "review" && ["approved", "blocked"].includes(e.to ?? ""))),
    merge: after.find((e) => e.to === "done" || (e.from === "review" && e.by === "merge-queue")),
    requeue: after.find((e) => e.to === "done"),
    start: after.find((e) => e.to === "building"),
  }[kind ?? ""];
  return found?.at ?? null;
}

// How a set of tasks went, to compare the half code hands over with the half the planner does (mode "half"), or now with
// before: how many reached review, how many of those the first review approved, and how long a hand-in waited for it.
export interface Went {
  tasks: number;
  merged: number;
  firstTime: number;
  waits: number[];
}
export function wentOf(tasks: Task[], { since }: { since: number }): Went {
  const out: Went = { tasks: 0, merged: 0, firstTime: 0, waits: [] };
  for (const t of tasks) {
    const handedIn = t.history.filter((e) => e.to === "review" && Date.parse(e.at) >= since);
    const first = handedIn[0];
    // One begun before the period went partly the old way.
    if (!first || t.history.some((e) => e.to === "review" && Date.parse(e.at) < since)) continue;
    const judged = (from: string) =>
      t.history.find(
        (e) =>
          e.at >= from && (e.what === "review approved" || (e.from === "review" && ["approved", "blocked"].includes(e.to ?? "") && e.by !== "merge-queue"))
      );
    const verdict = judged(first.at);
    if (!verdict) continue;
    out.tasks++;
    if (verdict.what === "review approved") out.firstTime++;
    if (t.status === "done") out.merged++;
    for (const e of handedIn) {
      const at = judged(e.at)?.at;
      if (at) out.waits.push((Date.parse(at) - Date.parse(e.at)) / 60_000);
    }
  }
  return out;
}
export const wentWords = (w: Went): string =>
  w.tasks
    ? `${w.tasks} reviewed, ${Math.round((100 * w.firstTime) / w.tasks)}% approved first time, ${w.merged} merged; a hand-in to its verdict took ${Math.round(median(w.waits))} min in the middle and ${Math.round(quantile(w.waits, 0.9))} or more for the slowest tenth`
    : "none reviewed yet";

// What code did of each hand-off, how long each had waited, and how many it gave the planner instead.
export interface DidRow {
  handoff: string;
  done: number;
  waits: number[];
  told: number;
}
export function didOf(ledger: LedgerEntry[], { since }: { since: number }): DidRow[] {
  const rows = new Map<string, DidRow>();
  for (const e of ledger) {
    if ((e.result !== "done" && e.result !== "told") || Date.parse(e.at) < since) continue;
    const row = rows.get(e.handoff) ?? { handoff: e.handoff, done: 0, waits: [], told: 0 };
    rows.set(e.handoff, row);
    if (e.result === "told") row.told++;
    else {
      row.done++;
      row.waits.push(e.waited);
    }
  }
  return [...rows.values()].sort((a, b) => b.done - a.done);
}

export function reportOf(ledger: LedgerEntry[], all: Task[], { since }: { since: number }): ShadowRow[] {
  const rows = new Map<string, ShadowRow>();
  for (const e of ledger) {
    if (e.result !== "would" || Date.parse(e.at) < since) continue;
    const t = all.find((x) => x.id === e.task);
    // What isn't about one task leaves nothing to compare with.
    if (!t || !["review", "security", "merge", "requeue", "start"].includes(e.key.split(":")[0] ?? "")) continue;
    const row = rows.get(e.handoff) ?? { handoff: e.handoff, would: 0, followed: 0, delays: [], missed: [] };
    row.would++;
    const at = followedAt(e, t);
    if (at) {
      row.followed++;
      row.delays.push((Date.parse(at) - Date.parse(e.at)) / 60_000);
    } else row.missed.push(`#${t.id}`);
    rows.set(e.handoff, row);
  }
  return [...rows.values()];
}
