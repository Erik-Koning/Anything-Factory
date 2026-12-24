// A team's own history, played back against a map: at every point where a task waited for someone, what the map would
// have had done and by whom, beside what happened (a6g handoffs try). It runs the same rules the dispatcher does
// (lib/dispatch.ts owed), over each task's recorded events, and touches nothing.
//
// Three things a history doesn't say, and are read from what followed: whether a branch needed the security reviewer (one
// looked at the task), whether a tester's needed a reviewer (one looked at it, or it merged without), and whether a branch
// handed in after a conflict was only rebased (it merged on its earlier approval). `inferred` counts them, so a
// comparison never passes for more than it is.
import { BATCH_MIN, type BranchFacts, codeTakes, type Due, forPlanner, owed } from "./dispatch.ts";
import type { Handoffs } from "./handoffs.ts";
import { CLAIMS, type Event, type Task } from "./tasks/model.ts";

export type Past = Pick<Task, "id" | "kind" | "severity" | "area" | "files" | "risk" | "ui" | "history"> &
  Partial<Pick<Task, "title">> & { security?: unknown };
export interface ReplayRow {
  handoff: string;
  title: string;
  times: number;
  code: number;
  // Minutes each waited, from when it was due to when it was done.
  waits: number[];
}
// What the team did, and how much of it was due just before, by the map's rules. `extra`: what no rule would ask for,
// a verdict given again on a commit that has one, or once the branch had gone back.
export interface Seen {
  expected: number;
  unexpected: string[];
  extra?: number;
}
export interface Replay {
  rows: ReplayRow[];
  // By the event each hand-off follows (lib/handoffs.ts EVENTS).
  seen: Record<string, Seen>;
  // What the planner took up from the list a quiet tick goes by (lib/dispatch.ts forPlanner), by the stage it was in.
  planner: Record<string, Seen>;
  // Merges of a task that wasn't in review, which only the planner makes, by hand.
  byHand: number;
  inferred: number;
}
interface Options {
  roles: readonly string[];
  // The roles whose branches always need a review (team.json review.required).
  required?: readonly string[];
}

const REVIEWERS = ["reviewer", "security-reviewer"];
const COUNCIL = { id: "c1", n: 1, seats: [{ seat: "seat" }], options: [], proposals: [], opinions: [] };
// The stages where the planner's own judgment moves a task on, and the word its list has for one there.
const JUDGES: Record<string, string> = { triage: "triage", researching: "asked about", blocked: "blocked" };
const judged = (e: Event): boolean => e.what === "review approved" || e.what === "security passed" || (e.from === "review" && REVIEWERS.includes(e.by));
const role = (by: string): string => by.split("@")[0] ?? by;

export function replay(map: Handoffs, past: Past[], { roles, required = ["builder", "scaffolder"] }: Options): Replay {
  const rows = new Map<string, ReplayRow>();
  const out: Replay = { rows: [], seen: {}, planner: {}, byHand: 0, inferred: 0 };
  // As if it were on, whatever its mode: the question is what the map says.
  const on: Handoffs = { ...map, mode: "on", schedules: {} };
  for (const p of past) {
    const history = p.history.map((e) => ({ ...e, by: role(e.by) }));
    const minded = history.some((e) => judged(e) && e.by === "security-reviewer");
    if (minded) out.inferred++;
    let facts: BranchFacts | null = null;
    let approved: string | null = null;
    let secured: string | null = null;
    let sha: string | null = null;
    let claimant = "builder";
    let status = "triage";
    let branch: string | null = null;
    let sent: "task.ready" | "review.changes" | "merge.conflict" = "task.ready";
    let council: unknown = null;
    let stream: Task["stream"] = null;
    let open: Due[] = [];
    let list: string[] = [];
    // One thing the team did: whether one of `events` was due for it, and how long it had waited.
    const did = (event: string, at: string, { also = [], extra = false }: { also?: string[]; extra?: boolean } = {}): void => {
      const due = open.filter((d) => d.event === event || also.includes(d.event));
      const seen = (out.seen[due[0]?.event ?? event] ??= { expected: 0, unexpected: [] });
      if (due.length) seen.expected++;
      else if (extra) seen.extra = (seen.extra ?? 0) + 1;
      else seen.unexpected.push(`#${p.id}`);
      for (const d of due) {
        const row = rows.get(d.handoff) ?? { handoff: d.handoff, title: d.title, times: 0, code: 0, waits: [] };
        row.times++;
        if (codeTakes("on", d)) row.code++;
        row.waits.push(Math.max(0, (Date.parse(at) - Date.parse(d.since)) / 60_000));
        rows.set(d.handoff, row);
      }
    };
    for (const [i, e] of history.entries()) {
      // What this event was, of what was due before it.
      if (judged(e)) {
        const mine = e.by === "reviewer";
        did(mine ? "task.submitted" : "security.needed", e.at, { extra: status !== "review" || (mine ? approved : secured) === sha });
      } else if (e.from === "review" && e.to === "done" && e.by === "merge-queue") did("verdicts.passed", e.at, { also: ["task.rebased"] });
      else if (e.to === "done" && e.by === "merge-queue" && e.sha) out.byHand++;
      else if (e.from === "approved" && e.to === "building") did(sent, e.at);
      else if (e.from === "proposed" && e.to && e.by === "approver") did("proposals.waiting", e.at);
      else if (e.what === "council seat") did("council.opened", e.at);
      else if (e.what === "stream concept") did("stream.wanted", e.at);
      const word = e.from && e.by === "planner" ? JUDGES[e.from] : undefined;
      if (word && e.from) {
        const seen = (out.planner[e.from] ??= { expected: 0, unexpected: [] });
        if (list.some((line) => line.startsWith(word))) seen.expected++;
        else seen.unexpected.push(`#${p.id}`);
      }
      // The state it leaves.
      if (e.to) status = e.to;
      else if (e.what.startsWith("added as ")) status = e.what.slice("added as ".length);
      if (e.to === "building") claimant = e.by;
      if (e.what === "council opened") council = { ...COUNCIL, openedAt: e.at };
      if (e.what === "council closed") council = null;
      if (e.what === "stream wanted") stream = { state: "wanted", at: e.at } as Task["stream"];
      if (e.what === "stream concept") stream = { state: "concept", at: e.at } as Task["stream"];
      if (e.to === "review") {
        branch ??= `a6g/b${p.id}-x`;
        sha = e.sha ?? `round-${i}`;
        const rest = history.slice(i + 1);
        const until = rest.findIndex((x) => x.from === "review");
        const round = until < 0 ? rest : rest.slice(0, until + 1);
        const looked = round.some((x) => judged(x) && x.by === "reviewer");
        const merged = round.some((x) => x.from === "review" && x.to === "done" && x.by === "merge-queue");
        const rebased = approved !== null && !looked && merged;
        const needsReview = required.includes(claimant) ? true : looked;
        if (rebased || !required.includes(claimant)) out.inferred++;
        // An earlier pass holds on a branch that was only rebased since.
        if (secured && rebased) secured = sha;
        facts = {
          review: approved ? { verdict: "approve", sha: approved, at: e.at, risk: p.risk ?? undefined } : null,
          security: null,
          checks: {},
          merge: null,
          queued: false,
          needsReview,
          rebasedFrom: rebased ? approved : null,
        };
      }
      if (e.what === "review approved" && facts) {
        approved = sha;
        facts = { ...facts, review: { verdict: "approve", sha: sha ?? "", at: e.at, risk: p.risk ?? undefined } };
      }
      if (e.what === "security passed" && facts) {
        secured = sha;
        facts = { ...facts, security: { verdict: "pass", sha: sha ?? "", at: e.at } };
      }
      // Out of review and not merged, whoever took it out: it's built again on its own branch. The merge queue clears its
      // round, as sendBackToRebase does.
      if (e.from === "review" && e.to !== "done") {
        if (e.by === "merge-queue") [sha, sent] = [null, "merge.conflict"];
        else sent = "review.changes";
        if (e.by !== "merge-queue" && e.to === "approved") approved = null;
      }
      const t = {
        ...p,
        title: p.title ?? "",
        body: "",
        status,
        branch,
        sha,
        after: [],
        parent: null,
        notes: [],
        claim: null,
        rounds: 0,
        critical: [],
        ask: null,
        score: {},
        council,
        stream,
        security: minded ? { files: [], sent: true, passed: secured } : null,
        by: "",
        history: history.slice(0, i + 1),
        createdAt: history[0]?.at ?? "",
        updatedAt: e.at,
      } as unknown as Task;
      const claims = Object.keys(CLAIMS).find((r) => roles.includes(r) && CLAIMS[r]?.includes(p.kind));
      const input = {
        map: on,
        roles,
        all: [t],
        // A batch of proposals waits a moment for others to join it, which a task's own history can't show.
        now: Date.parse(e.at) + BATCH_MIN * 60_000,
        hold: null,
        starts: status === "approved" && claims ? [{ id: p.id, role: claims, size: "M" as const, cost: 0 }] : [],
        branches: status === "review" && branch && facts ? { [branch]: facts } : {},
        members: [],
        running: {},
        ledger: [],
      };
      open = owed(input);
      list = forPlanner(input, open);
    }
  }
  out.rows = [...rows.values()].sort((a, b) => b.times - a.times);
  return out;
}

export const quantile = (n: number[], q: number): number => {
  const sorted = [...n].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? 0;
};
