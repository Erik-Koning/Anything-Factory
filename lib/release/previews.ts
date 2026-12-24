// Previews: a branch in review put up to be looked at, by code, with the operator's own commands and made-up data
// (Article 7, policy "previews"). One per branch, moved to each commit that's handed in, and one for the last cycle
// where the operator asks. Its record says what's up and where; a preview is "up" only once it answered. Everything
// that was ever started is taken down again, a failed one too: what it left behind may cost money.
import { existsSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { attested, genuine } from "../attest.ts";
import type { Team } from "../config.ts";
import { stateDir } from "../paths.ts";
import type { BranchFacts, LedgerEntry } from "../dispatch.ts";
import type { MemberNow } from "../members.ts";
import type { Task } from "../tasks/model.ts";
import { hash, readJson, writeJson } from "../util.ts";
import type { PreviewRules } from "./config.ts";

export interface Preview {
  name: string;
  // What it shows: a task's branch, or a cycle; neither for a rehearsal's.
  branch: string | null;
  task: string | null;
  cycle: string | null;
  sha: string;
  url: string | null;
  // failed: it was started and never answered, so something may be there all the same. stuck: it couldn't be removed.
  state: "making" | "up" | "failed" | "stuck";
  at: string;
  why?: string;
  // The commit whose release.json it was made by, for one that's left when the file has no previews any more.
  rules: string;
}
const previewsDir = (home: string): string => join(stateDir(home), "previews");
const file = (home: string, name: string): string => join(previewsDir(home), `${name}.json`);
// A rehearsal's (rehearse.ts), on a commit of the integration branch.
export const REHEARSAL = "rehearsal";
// The only names previewName and a rehearsal give: a command that removes is never handed another.
const NAME = new RegExp(`^(?:${REHEARSAL}|[a-z0-9][a-z0-9-]*-[0-9a-f]{5})$`);
export const readPreview = (home: string, name: string): Preview | null => {
  try {
    const preview = NAME.test(name) ? readJson<Preview | null>(file(home, name), null) : null;
    return preview?.name === name ? preview : null;
  } catch {
    return null;
  }
};
type Whose = Pick<Team, "name" | "sandbox">;
export const writePreview = (home: string, team: Whose, preview: Preview): void =>
  writeJson(file(home, preview.name), attested(team, "release", `preview:${preview.name}`, preview));
export const knownPreview = (team: Whose, preview: Preview): boolean => genuine(team, "release", `preview:${preview.name}`, preview);
export const forgetPreview = (home: string, name: string): void => rmSync(file(home, name), { force: true });
export const previewsUp = (home: string): Preview[] =>
  existsSync(previewsDir(home))
    ? readdirSync(previewsDir(home))
        .filter((name) => name.endsWith(".json"))
        .sort()
        .flatMap((name) => readPreview(home, name.replace(/\.json$/, "")) ?? [])
    : [];

// A name a host's address may hold, the same one for a branch each time.
export const previewName = (branch: string): string =>
  `${branch
    .replace(/^.*\//, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32)
    .replace(/-+$/, "")}-${hash(branch).slice(0, 5)}`.replace(/^-/, "p-");
export const cycleName = (cycle: string): string => previewName(`cycle-${cycle}`);

// The preview of a task's branch at the commit that's in review, if it's up.
export const previewOf = (up: Preview[], t: Pick<Task, "branch" | "sha">): Preview | null =>
  up.find((p) => p.branch !== null && p.branch === t.branch && p.sha === t.sha && p.state === "up" && p.url) ?? null;

export interface PreviewDue {
  event: "preview.wanted" | "preview.over";
  key: string;
  task: Task | null;
  branch: string | null;
  sha: string | null;
  preview: string;
  cycle?: string;
  since: string;
  note?: string;
}
export interface PreviewFacts {
  rules: Pick<PreviewRules, "most" | "cycle" | "timeLimitMin"> | null;
  up: Preview[];
  // What they're made with now (preview-jobs.ts previewSetup): it's in each key, so what was tried with something else
  // doesn't count.
  setup?: string;
}
const short = (sha: string | null): string => (sha ?? "none").slice(0, 12);
const live = (t: Task): boolean => t.status !== "done" && t.status !== "rejected";

// What's to be put up and taken down. Pure, as all of owed() is (lib/dispatch.ts).
export function previewDues(
  { rules, up, setup }: PreviewFacts,
  { all, branches, cycles, members }: { all: Task[]; branches: Record<string, BranchFacts>; cycles: { id: string; at: string }[]; members: MemberNow[] }
): PreviewDue[] {
  const dues: PreviewDue[] = [];
  const by = setup ? `:${setup}` : "";
  // One thing at a time about each.
  const busy = (name: string, but: string): boolean =>
    members.some((m) => m.atWork && m.key !== but && (m.key.startsWith(`preview:${name}:`) || m.key.startsWith(`unpreview:${name}:`)));
  const last = rules?.cycle ? cycles.at(-1) : undefined;
  const lastUp = last && up.some((p) => p.cycle === last.id && p.state === "up");
  const over = up.filter((p) => {
    if (p.branch) return !rules || !all.some((t) => t.branch === p.branch && live(t));
    if (p.cycle) return !last || (p.cycle !== last.id && lastUp);
    // A rehearsal's, whose job is gone: it takes its own down.
    return !members.some((m) => m.atWork && m.key.startsWith("schedule:rehearse-rollback:"));
  });
  for (const p of over) {
    const key = `unpreview:${p.name}:${short(p.sha)}:${Date.parse(p.at)}${by}`;
    if (!busy(p.name, key)) {
      const task = all.find((t) => t.id === p.task) ?? null;
      dues.push({
        event: "preview.over",
        key,
        task,
        branch: p.branch,
        sha: p.sha,
        preview: p.name,
        since: p.at,
        ...(p.cycle ? { cycle: p.cycle } : {}),
        ...(p.why ? { note: p.why } : {}),
      });
    }
  }
  if (!rules) return dues;
  let places = rules.most - up.length;
  const want = (name: string, due: Omit<PreviewDue, "event" | "preview">): void => {
    const mine = up.find((p) => p.name === name);
    if (!mine && places-- <= 0) return;
    if (busy(name, due.key)) return;
    dues.push({ event: "preview.wanted", preview: name, ...due, ...(mine?.why ? { note: mine.why } : {}) });
  };
  for (const t of all) {
    if (t.status !== "review" || !t.branch || !t.sha || t.handsOff || branches[t.branch]?.unread) continue;
    const name = previewName(t.branch);
    const mine = up.find((p) => p.name === name);
    if (mine?.state === "up" && mine.sha === t.sha) continue;
    want(name, {
      key: `preview:${name}:${short(t.sha)}${by}`,
      task: t,
      branch: t.branch,
      sha: t.sha,
      since: t.history.findLast((e) => e.to === "review")?.at ?? t.updatedAt,
    });
  }
  if (last && !lastUp) {
    const name = cycleName(last.id);
    want(name, { key: `preview:${name}:cycle${by}`, task: null, branch: null, sha: null, cycle: last.id, since: last.at });
  }
  return dues;
}

// Whether a branch's reviewer waits for its preview: while it's being made, or about to be, and no longer than making
// one may take.
export function waitsForPreview(
  t: Task,
  dues: PreviewDue[],
  { rules, members, ledger, now }: { rules: PreviewFacts["rules"]; members: MemberNow[]; ledger: LedgerEntry[]; now: number }
): boolean {
  const due = dues.find((d) => d.event === "preview.wanted" && d.branch !== null && d.branch === t.branch && d.sha === t.sha);
  if (!due || !rules || now - Date.parse(due.since) > rules.timeLimitMin * 60_000) return false;
  return !ledger.some((e) => e.key === due.key && e.result === "told") && !(members.filter((m) => m.key === due.key && !m.atWork).length >= 2);
}
