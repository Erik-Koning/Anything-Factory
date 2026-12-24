// Throwaway versions of a big bet, before anyone builds it (a6g task prototype, lib/commands/prototype.ts). The planner
// marks the task and says why it's worth it; builders each make one version on a branch of its own, quickly, to be
// looked at and used, not kept; the operator picks one, or none. Until then nobody claims the task, and the versions
// never merge: what's picked is built properly afterwards, on the task's own branch.
//
// The web app reads this file with the model, so nothing here runs a program or reads a file.
import { type Note, OPERATOR, type Task } from "./model.ts";

export const VERSIONS = { usual: 3, least: 2, most: 5 };
// Versions begun, finished or not, past which the task is settled some other way.
export const BEGUN_MOST = 10;
export interface Version {
  n: number;
  // What sets it apart from the others.
  idea: string;
  branch: string;
  at: string;
  // Once it's handed in: when, its commit, how to see it, and what its builder met going through it as a person would.
  in?: string;
  sha?: string;
  see?: string;
  walk?: { did: string; saw: string }[];
}
export interface Prototype {
  // How many versions were asked for, and why.
  want: number;
  why: string;
  by: string;
  at: string;
  versions: Version[];
  // How it ended: the operator's pick (null: none of them), or that they were called off.
  picked?: { n: number | null; why: string; by: string; at: string; off?: true };
}

export const awaitsPrototype = (t: Pick<Task, "prototype">): boolean => Boolean(t.prototype) && !t.prototype?.picked;
export const handedIn = (p: Prototype): Version[] => p.versions.filter((v) => v.sha);
// Whether the operator has something to pick from: as many as were asked for are in.
export const readyToPick = (p: Prototype): boolean => !p.picked && handedIn(p).length >= p.want;

export const operatorPicks = (t: Pick<Task, "prototype">): boolean => Boolean(t.prototype && readyToPick(t.prototype));

// A version's branch: the builder's lane and the task's number, so the guard and the accounts take it for the task's.
export const versionBranch = (task: string, n: number, prefix: string): string => `${prefix}/b${task}-prototype-${n}`;
export const looksLikeVersion = (branch: string): boolean => /\/b\d+-prototype-\d+$/.test(branch);

// Its mark, wherever the task shows, and in lines on its own page.
export function prototypeLabel(t: Pick<Task, "prototype">): string | null {
  const p = t.prototype;
  if (!p) return null;
  if (p.picked?.off) return "prototypes: called off";
  if (p.picked) return p.picked.n === null ? "prototypes: none picked" : `prototypes: version ${p.picked.n} picked`;
  return readyToPick(p) ? "prototypes: to pick from" : `prototypes: ${handedIn(p).length} of ${p.want}`;
}
export function prototypeLines(t: Pick<Task, "id" | "prototype">): string[] {
  const p = t.prototype;
  if (!p) return [];
  const settled = p.picked;
  const head = settled?.off
    ? `prototypes: called off (${settled.why}); it's built as it's written`
    : settled?.n === null
      ? `prototypes: none was picked (${settled.why}); it's built as it's written`
      : settled
        ? `prototypes: version ${settled.n} was picked (${settled.why}). Build it properly on the task's own branch: read the version for its idea, and bring over none of its commits, which never merge`
        : `prototypes: ${p.want} throwaway versions before it's built (${p.why}). ${
            readyToPick(p)
              ? `They're in, for the operator to pick from: a6g task prototype ${t.id} pick <n>|none --why "…"`
              : "Nobody claims the task until the operator has picked one"
          }`;
  return [
    head,
    ...p.versions.flatMap((v) => [
      `  version ${v.n}: ${v.idea} [${v.branch}${v.sha ? ` at ${v.sha.slice(0, 9)}` : ", being made"}]`,
      ...(v.see ? [`    to see it: ${v.see}`] : []),
      ...(v.walk ?? []).map((step) => `    - ${step.did} -> ${step.saw}`),
    ]),
  ];
}

// The operator's answer the planner may record a pick from: given on the task once the versions were in, so it's about
// them. The pick is theirs; the planner only writes it down.
export function pickAnswer(t: Pick<Task, "notes" | "prototype">): Note | null {
  const last = handedIn(t.prototype ?? { want: 0, why: "", by: "", at: "", versions: [] }).reduce((at, v) => (v.in && v.in > at ? v.in : at), "");
  if (!t.prototype || !readyToPick(t.prototype)) return null;
  return t.notes.findLast((note) => note.kind === "answer" && note.by === OPERATOR && note.at >= last) ?? null;
}
// The one version words name ("version 2", "prototype 2", "go with 2"), or null when they name none, or more than one.
export function versionNamed(words: string): number | null {
  const named = new Set([...words.matchAll(/\b(?:version|prototype|with|pick|number)\s+#?(\d+)\b/gi)].map((m) => Number(m[1])));
  return named.size === 1 ? ([...named][0] ?? null) : null;
}

// Why a branch can't merge, or null: it's a version, or it holds a version's work. `holds(ref)`: whether the branch has
// commits of `ref` that the integration branch doesn't.
export function thrownAway(tasks: Pick<Task, "id" | "prototype">[], branch: string, holds: (ref: string) => boolean): string | null {
  for (const t of tasks)
    for (const v of t.prototype?.versions ?? []) {
      if (v.branch === branch) return `${branch} is a prototype of task ${t.id}, made to be thrown away: what's picked is built on the task's own branch`;
      if ([v.sha, v.branch].some((ref) => ref && holds(ref)))
        return `${branch} holds commits of ${v.branch}, a prototype made to be thrown away: build it afresh, from the integration branch`;
    }
  return null;
}
