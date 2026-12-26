// How the app stands with the people who use it, as this machine knows it: what's wrong with it, for a6g status
// (lib/health.ts); what the lead reports, which the web app's team page shows (lib/tasks/teams.ts); and what would be
// left running by nobody if the team were taken off this machine.
import { existsSync } from "node:fs";
import { branchEnvs } from "../branch-env.ts";
import { loadTeam } from "../config.ts";
import { sameProcess } from "../lock.ts";
import { isThisMachine } from "../machine.ts";
import type { RegistryEntry } from "../paths.ts";
import { ownRelease, releaseNow } from "../release-elsewhere.ts";
import type { Task } from "../tasks/model.ts";
import { openStore } from "../tasks/store.ts";
import type { ReleasesState } from "../tasks/teams.ts";
import { quoted } from "../untrusted.ts";
import { inShort } from "../util.ts";
import { releaseFile } from "./config.ts";
import { type Fault, faults } from "./faults.ts";
import { lastRuns } from "./jobs.ts";
import { type Preview, previewsUp, REHEARSAL } from "./previews.ts";
import { releases, type ReleaseState, stateWords, thereNow, UNDER_WAY } from "./record.ts";
import { leftShown } from "./rehearse.ts";
import { JOB, waitsForYou, WAITS } from "./run.ts";

type Entry = Pick<RegistryEntry, "name" | "home" | "run" | "tasks" | "worker">;
const RECENT_MS = 86_400_000;
const wentWrong = (state: string): boolean => state === "failed" || state === "cut-off";
const CLOSED = ["done", "rejected"];

// The faults nobody has dealt with, the newest first: a fault whose task is closed is, and one whose task can't be read
// isn't known to be.
async function openFaults(all: Fault[], taskOf: (id: string) => Promise<Task | null>, most: number): Promise<Fault[]> {
  const open: Fault[] = [];
  for (const f of all.toSorted((a, b) => (a.last < b.last ? 1 : -1))) {
    if (open.length >= most) break;
    const task = f.task ? await taskOf(f.task).catch(() => null) : null;
    if (!task || !CLOSED.includes(task.status)) open.push(f);
  }
  return open;
}
const times = (n: number): string => (n === 1 ? "once" : `${n} times`);
const showsOf = (p: Preview): string => p.branch ?? (p.cycle ? `cycle ${p.cycle}` : "a rehearsal");
// The place a rehearsal couldn't take away, or died before it could; one that's under way has its own.
function leftPlace(home: string): { place: string; at: string } | null {
  const left = leftShown(home);
  return left && left.there !== false && !sameProcess(left.owner.pid, left.owner.started) ? left : null;
}

export interface Trouble {
  what: "release" | "faults";
  says: string;
  since?: string;
}
// What's wrong now, on a paused team too, since its app is in use. The lead says it for the team; a machine that only
// stands by or builds says what it left itself.
export async function releaseTroubles(entry: Entry, now = Date.now()): Promise<Trouble[]> {
  const found: Trouble[] = [];
  const add = (what: Trouble["what"], says: string, since?: string): void => void found.push({ what, says, ...(since ? { since } : {}) });
  try {
    const left = leftPlace(entry.home);
    if (left) add("release", `${left.place}, with a copy of its live data, is still there from a rehearsal (a6g release down ${left.place})`, left.at);
    if (entry.worker) return found;
    const [there, live] = [thereNow(releases(entry.home)), releaseNow(entry) ?? ownRelease(entry.home)];
    if (live && wentWrong(live.state)) {
      const why = there?.id === live.id && isThisMachine(live.machine, entry.name) && there?.why ? `: ${there.why}` : "";
      add(
        "release",
        `${live.id ? `release ${live.id}` : "what's live"} ${stateWords({ state: live.state as ReleaseState })}${isThisMachine(live.machine, entry.name) ? "" : ` (${live.machine} put it live)`}${why}`,
        live.at
      );
    }
    for (const p of previewsUp(entry.home))
      if (p.state === "stuck") add("release", `the preview of ${showsOf(p)} can't be taken down (a6g release down ${p.name}): ${p.why ?? ""}`, p.at);
    if (existsSync(releaseFile(entry.home))) {
      const ran = lastRuns(entry.home);
      for (const job of Object.values(JOB)) {
        const last = ran[job];
        if (last && !last.ok) add("release", `${job} doesn't work: ${last.said}`, last.since);
      }
      const waits = waitsForYou({ home: entry.home, run: entry.run, team: loadTeam(entry.home, { strict: false }) });
      for (const [job, why] of Object.entries(waits)) add("release", `${WAITS[job as keyof typeof WAITS]} waits for you: ${why}`);
    }
    const recent = faults(entry.home).filter((f) => now - Date.parse(f.last) < RECENT_MS);
    if (!recent.length) return found;
    const store = recent.some((f) => f.task) && entry.tasks ? await openStore({ name: entry.name, tasks: entry.tasks }, entry.run) : null;
    try {
      const open = await openFaults(recent, async (id) => (store ? store.tasks.get(id) : null), recent.length);
      const some = open.slice(0, 3).map((f) => `${f.id} ${quoted(f.title.slice(0, 80))} (${times(f.count)}${f.task ? `, #${f.task}` : ""})`);
      if (open.length)
        add(
          "faults",
          `its live app went wrong in the last day in ${open.length === 1 ? "a way" : `${open.length} ways`} not dealt with yet: ${some.join("; ")}${open.length > 3 ? `; and ${open.length - 3} more` : ""} (a6g release fault)`,
          open.map((f) => f.first).sort()[0]
        );
    } finally {
      await store?.close();
    }
  } catch (error) {
    add("release", `how its live app stands can't be read: ${inShort(error)}`);
  }
  return found;
}

// What the lead reports, for a team that says how its app reaches people, and nothing for any other.
const MOST = { releases: 5, faults: 10, said: 200 };
export async function releasesOf(entry: Entry, taskOf: (id: string) => Promise<Task | null>): Promise<ReleasesState | null> {
  if (entry.worker || !existsSync(releaseFile(entry.home))) return null;
  const all = releases(entry.home);
  const live = releaseNow(entry) ?? ownRelease(entry.home);
  const cut = (text: string): string => text.slice(0, MOST.said);
  const ran = lastRuns(entry.home);
  return {
    live: live && {
      ...{ id: live.id, commit: live.commit, at: live.at, machine: live.machine, how: stateWords({ state: live.state as ReleaseState }) },
      ...(wentWrong(live.state) ? { wrong: true } : {}),
    },
    last: all
      .slice(-MOST.releases)
      .reverse()
      .map((r) => ({
        id: r.id,
        commit: r.commit,
        at: r.endedAt ?? r.promotedAt ?? r.at,
        how: stateWords(r),
        ...(wentWrong(r.state) && !r.endedAt ? { wrong: true as const } : {}),
        ...(r.why ? { why: cut(r.why) } : {}),
      })),
    previews: previewsUp(entry.home)
      .filter((p) => p.name !== REHEARSAL)
      .map((p) => ({ shows: showsOf(p), task: p.task, sha: p.sha, at: p.at, state: p.state, url: p.url })),
    faults: (await openFaults(faults(entry.home), taskOf, MOST.faults)).map((f) => ({
      ...{ id: f.id, title: f.title.slice(0, 120), count: f.count, last: f.last, task: f.task },
    })),
    rehearsals: (["restore", "rollback"] as const).flatMap((what) => {
      const last = ran[JOB[what]];
      return last ? [{ what, ok: last.ok, at: last.at, said: cut(last.said) }] : [];
    }),
  };
}

// What's still up that only this machine takes down, a line each with how: once the team is off it, nobody does.
export function stillUp(entry: Pick<RegistryEntry, "home" | "run">): string[] {
  const under = releases(entry.home).filter((r) => UNDER_WAY.includes(r.state));
  const left = leftPlace(entry.home);
  return [
    ...under.map((r) => `release ${r.id} is ${stateWords(r)}: wait for how it ends (a6g release)`),
    ...previewsUp(entry.home).map((p) => `the preview of ${showsOf(p)}${p.url ? `, ${p.url}` : ""}: a6g release down ${p.name}`),
    ...branchEnvs(entry.run).map((env) => `the environment of ${env.branch}: a6g env down --branch ${env.branch}`),
    ...(left ? [`${left.place}, a rehearsal's, with a copy of your live data: a6g release down ${left.place}`] : []),
  ];
}
