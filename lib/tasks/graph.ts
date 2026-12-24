// The task graph as a BetterDiagrams document, generated from the tasks and never edited: a band per journey with its
// tasks inside, a band for the tasks in no journey, columns by how many tasks must come first, and an edge for each
// dependency. Open it with `npx @mosphere/better-diagrams <file>`; a6g serve draws the same layout itself. The web app
// also draws it by level (levelDiagram, below): the journeys on the top level, their tasks drilled into.
//
// What the team decided in its operator's place is part of the graph (lineage, below): a decision flagged for them (a
// council's among them) is a card of its own, dated, drawn before the task it was decided on and before the work that
// follows from it (Task.decision), so when it was made and what came after it can be read back.
import type { DecisionRecord } from "./decisions.ts";
import { leadOf } from "./group.ts";
import {
  type Claim,
  claimOrder,
  fromStakeholder,
  heldForWhole,
  heldLabel,
  ideasQueued,
  journeyDue,
  type Kind,
  OPERATOR,
  streamLabel,
  type Task,
} from "./model.ts";
import { awaitsPrototype } from "./prototype.ts";

const W = 220;
const H = 76;
const COL = W + 48;
const ROW = H + 20;
const PAD = 24;
const TOP = 44;

const ICON: Record<Kind, string> = {
  feature: "code",
  bug: "activity",
  ux: "eye",
  test: "check",
  "test-infra": "gear",
  scaffold: "gear",
  chore: "gear",
  research: "search",
  journey: "layers",
  design: "eye",
  direction: "search",
};

// What a drawing draws: every task but those rejected (unless `all`) and a direction proposal, which is put to the
// operator on a card of its own (web/components/direction-card.tsx), not drawn as work; and with `only`, just those.
const drawable = (t: Task, all: boolean, only?: ReadonlySet<string>): boolean =>
  (all || t.status !== "rejected") && t.kind !== "direction" && (!only || only.has(t.id));

// --- The queue -------------------------------------------------------------------------------------------------------
// Work under way: claimed to be built, or in review. In progress, whether or not anyone is on it this minute.
export const underWay = (t: Pick<Task, "status" | "kind">): boolean =>
  (t.status === "building" || t.status === "review") && t.kind !== "journey" && t.kind !== "direction";
// Work under way that someone is on now, which a drawing marks as at work (a card with status "active", which the web
// app animates): being built under a lease its member's heartbeat keeps renewing, on whichever Mac (a member stopped, a
// team stopped or a Mac switched off lets it run out); or in review while the team reports a reviewer at work
// (`reviewing`: review holds no lease, so that's the most there is to go on).
export const atWorkNow = (t: Task, { now = Date.now(), reviewing = false }: { now?: number; reviewing?: boolean } = {}): boolean =>
  underWay(t) && (t.status === "building" ? Boolean(t.claim && Date.parse(t.claim.until) > now) : reviewing);
// When a task was done: its last move to done.
export const doneAt = (t: Task): string => t.history.findLast((e) => e.to === "done")?.at ?? t.updatedAt;
// How long it has been since a time, in the web app's units (web/components/ui.tsx Ago): the same wherever its reader
// is, so a drawing made on the server says it right without knowing their time zone. Null under a minute, and for a
// time that can't be read.
export function sinceWords(iso: string, now = Date.now()): string | null {
  const seconds = Math.round((now - Date.parse(iso)) / 1000);
  if (Number.isNaN(seconds) || seconds < 60) return null;
  return seconds < 3600 ? `${Math.round(seconds / 60)} min` : seconds < 86_400 ? `${Math.round(seconds / 3600)} h` : `${Math.round(seconds / 86_400)} d`;
}
// How long ago, in the same words.
export function agoWords(iso: string, now = Date.now()): string {
  if (Number.isNaN(Date.parse(iso))) return "at a time unknown";
  const since = sinceWords(iso, now);
  return since ? `${since} ago` : "just now";
}
// Who holds a task, in words. Someone on it now (`on`): for how long, since they claimed it, so work a member has sat
// on for hours shows. Else it's held with its lease run out (a member stopped, a team stopped).
export function heldWords(claim: Claim, on: boolean, now = Date.now()): string {
  if (!on) return `held by the ${claim.role}`;
  const since = sinceWords(claim.at, now);
  return since ? `the ${claim.role} has been on it ${since}` : `the ${claim.role} is on it`;
}

// The work queued to be built (model.ts ideasQueued: features from triage to approved that no builder has begun, the
// count the planner keeps at the team's minimum), as a drawing shows it on its own: those features and the work under
// way (`active`, every kind), inside the journeys that hold them (`ids`, for a drawing's `only`). Where a run of that
// work starts after work that's done, the task done last before it is drawn too, faded (`led`): where the queue picks
// up from. What else comes before one and isn't drawn is said on its card instead, with where it stands (`before`,
// unless it's done), so the order isn't lost; and the first a builder would take is marked (`next`).
export interface QueuedView {
  ids: Set<string>;
  queued: Task[];
  active: Task[];
  led: Set<string>;
  next: string | null;
  before: Map<string, string[]>;
}
export function queuedView(all: Task[]): QueuedView {
  const byId = new Map(all.map((t) => [t.id, t]));
  const queued = ideasQueued(all).sort(claimOrder);
  const active = all.filter(underWay).sort(claimOrder);
  const ids = new Set([...active, ...queued].map((t) => t.id));
  // Each run's first task (nothing drawn comes before it): the one done last of those it comes after.
  const led = new Set<string>();
  for (const t of [...active, ...queued]) {
    if (t.after.some((id) => ids.has(id))) continue;
    const done = t.after.flatMap((id) => {
      const d = byId.get(id);
      return d && d.status === "done" && d.kind !== "journey" && d.kind !== "direction" ? [d] : [];
    });
    const last = done.sort((a, b) => doneAt(b).localeCompare(doneAt(a)) || claimOrder(a, b))[0];
    if (last) led.add(last.id);
  }
  for (const id of led) ids.add(id);
  for (const id of [...ids]) {
    const seen = new Set<string>();
    for (let p = byId.get(id)?.parent ?? null; p && !seen.has(p) && byId.get(p)?.kind === "journey"; p = byId.get(p)?.parent ?? null) {
      seen.add(p);
      ids.add(p);
    }
  }
  const before = new Map<string, string[]>();
  for (const t of queued) {
    const hidden = t.after.filter((id) => !ids.has(id) && byId.get(id)?.status !== "done");
    if (hidden.length)
      before.set(
        t.id,
        hidden.map((id) => `after #${id}, ${byId.has(id) ? standingOf(byId.get(id)!, byId) : "gone"}`)
      );
  }
  const next =
    queued.find(
      (t) => t.status === "approved" && !unfinishedBefore(t, byId).length && !heldForWhole(t, byId) && !t.stream && !awaitsPrototype(t) && !leadOf(t, byId)
    )?.id ?? null;
  return { ids, queued, active, led, next, before };
}
// How many tasks a journey (or NO_JOURNEY) holds in all, for a drawing of the queue to say how many of them are queued.
export const tasksIn = (all: Task[], id: string): number =>
  all.filter(
    (t) =>
      t.kind !== "journey" &&
      t.kind !== "direction" &&
      t.status !== "rejected" &&
      (id === NO_JOURNEY ? !t.parent || all.find((j) => j.id === t.parent)?.kind !== "journey" : t.parent === id)
  ).length;

export interface Placed {
  task: Task;
  band: string;
  col: number;
  row: number;
  // How many steps come before it in its band (its column, before a tall column wraps into the next).
  step: number;
  // An idea not approved yet, after the rest (looseIn).
  loose: boolean;
}
export interface Band {
  id: string;
  label: string;
  journey: Task | null;
  cols: number;
  rows: number;
  // How many of its rows, at the top, are decisions' lanes (layout).
  lanes: number;
}

// --- Decisions -----------------------------------------------------------------------------------------------------

// As much of a decision's record as the graph draws (decisions.ts). A type only: the web app's browser code reads this
// file, and takes none of the store's with it.
export type Decided = Pick<DecisionRecord, "id" | "question" | "decision" | "topic" | "route" | "tasks" | "at" | "review" | "council">;

// A decision the graph draws, with the tasks drawn that it's tied to: those it was decided on (its record's tasks),
// and those that follow from it (Task.decision) and aren't among the first; and `after`, the tasks drawn that those it
// was decided on come after (but for its own), which it comes after too. A drawing runs those lines through the
// decision (#2 → d1 → #3), not past it: what the team decided reads as a step in the work.
export interface Lineage {
  decision: Decided;
  on: string[];
  led: string[];
  after: string[];
}

// The decisions the graph draws, oldest first: the ones flagged for the operator (every one a council settled is), and
// any that work follows from, wherever a task of theirs is drawn. The rest of the log stays in the log.
export function lineage(shown: Task[], decisions: Decided[]): Lineage[] {
  const ids = new Set(shown.map((t) => t.id));
  const byId = new Map(shown.map((t) => [t.id, t]));
  return [...decisions]
    .sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id, "en", { numeric: true }))
    .flatMap((decision) => {
      // An id a task has too couldn't be told from it.
      if (ids.has(decision.id) || decision.id === NO_JOURNEY) return [];
      const on = [...new Set(decision.tasks)].filter((id) => ids.has(id));
      const follows = shown.filter((t) => t.decision === decision.id).map((t) => t.id);
      const led = follows.filter((id) => !on.includes(id));
      const after = [...new Set(on.flatMap((id) => byId.get(id)?.after ?? []))].filter((id) => ids.has(id) && !on.includes(id) && !led.includes(id));
      return (decision.route === "tell" || follows.length) && (on.length || led.length) ? [{ decision, on, led, after }] : [];
    });
}

// The dependencies a drawing runs through a decision rather than draws itself (Lineage), as "dep>task".
export const throughDecisions = (lines: Lineage[], byId: Map<string, Task>): Set<string> =>
  new Set(lines.flatMap((l) => l.on.flatMap((id) => (byId.get(id)?.after ?? []).filter((dep) => l.after.includes(dep)).map((dep) => `${dep}>${id}`))));

// Work not approved yet that nothing comes before, nothing waits on and no decision drawn is tied to: an idea, not a
// step in the work, so a drawing puts it after the rest of its band or level rather than in the first step.
const UNAPPROVED = new Set<string>(["triage", "proposed", "researching"]);
export function looseIn(shown: Task[], lines: Lineage[]): Set<string> {
  const ids = new Set(shown.map((t) => t.id));
  const waited = new Set(shown.flatMap((t) => [...t.after, ...(t.wait?.on ?? [])]));
  const tied = new Set(lines.flatMap((l) => [...l.on, ...l.led]));
  return new Set(
    shown
      .filter((t) => t.kind !== "journey" && UNAPPROVED.has(t.status) && !t.after.some((id) => ids.has(id)) && !waited.has(t.id) && !tied.has(t.id))
      .map((t) => t.id)
  );
}

// The work that follows from a decision and comes after other work tied to it is reached through that work: a drawing
// draws no line of its own to it (the decision's card names it), which would run beside the other.
export const ledDirectly = (line: Lineage, byId: Map<string, Task>): string[] =>
  line.led.filter((id) => !(byId.get(id)?.after ?? []).some((dep) => line.on.includes(dep) || line.led.includes(dep)));

// --- Who it came from ------------------------------------------------------------------------------------------------
// The operator gave it; someone asked for it (a stakeholder, or a request the planner turned into it); or the team
// added it on its own (its planner, tester, innovator…). Every drawing says which.
export type Origin = "operator" | "requested" | "team";
export const originOf = (t: Pick<Task, "by" | "request">): Origin => (t.by === OPERATOR ? "operator" : fromStakeholder(t) ? "requested" : "team");
// In words, for a reader who isn't the operator (a caller that knows it's them says "from you").
export const originWords = (t: Pick<Task, "by" | "request">): string =>
  ({ operator: "from the operator", requested: "requested", team: `added by the ${t.by}` })[originOf(t)];

// The day a decision was made, as a diagram dates a card (YYYY-MM-DD, in UTC: a caller that knows where its reader is
// gives the day there).
export const dayOf = (iso: string): string => iso.slice(0, 10);
// How the operator reviewed a decision, saying who.
export const verdictWords = (verdict: "agreed" | "overturned" | null, you: boolean): string | null =>
  verdict ? `${you ? "you" : "the operator"} ${verdict === "agreed" ? "agreed" : "overturned it"}` : null;

// The same day in words, as the web app's pages write one ("25 Nov 2026").
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const dayWords = (iso: string): string => {
  const [y, m, d] = dayOf(iso).split("-").map(Number);
  return y && m && d ? `${d} ${MONTHS[m - 1]} ${y}` : dayOf(iso);
};

// Who decided, and how the operator has reviewed it, in a few words. `reviewed` is the review in force (one asked for
// and not yet written onto the record counts, for a caller that has the operator's controls).
export type Reviewed = (decision: Decided) => "agreed" | "overturned" | null;
const written: Reviewed = (d) => d.review?.verdict ?? null;
export const decidedBy = (d: Decided): string =>
  d.council
    ? d.council.outcome?.led
      ? `the planner, on a council of ${d.council.opinions.length}`
      : `council of ${d.council.opinions.length}`
    : "the planner";
export function decisionWords(d: Decided, reviewed: Reviewed = written): string {
  return [decidedBy(d), d.topic, reviewed(d) ?? (d.route === "tell" ? "to review" : null)].filter(Boolean).join(" · ");
}

export interface PlacedDecision extends Lineage {
  band: string;
  col: number;
  row: number;
  step: number;
}

// The columns decisions hang over, in lanes above the work: each straight over the task it was about (its first),
// so the line to that task is a short drop; where another decision is over that column, over the column of another
// task it's tied to, else the nearest free column, else a lane lower. `wants` are each decision's tasks' columns, the
// first first, the decisions oldest first; `cols`, how many columns there are.
function overColumns(wants: number[][], cols: number): { lane: number; col: number }[] {
  const taken: Set<number>[] = [new Set()];
  return wants.map((want) => {
    const first = want[0] ?? 0;
    const near = Array.from({ length: Math.max(cols, first + 1) * 2 + 1 }, (_, i) => first + (i % 2 ? -1 : 1) * Math.ceil(i / 2)).filter(
      (c) => c >= 0 && c < Math.max(cols, first + 1)
    );
    const free = [...new Set([...want, ...near])].find((c) => !taken[0]!.has(c));
    if (free !== undefined) {
      taken[0]!.add(free);
      return { lane: 0, col: free };
    }
    for (let lane = 1; ; lane++) {
      const used = taken[lane] ?? (taken[lane] = new Set());
      if (used.has(first)) continue;
      used.add(first);
      return { lane, col: first };
    }
  });
}

// Where each task goes: its band (its journey, or none) and its column (the longest chain of tasks before it); a band
// of work with nothing between it fills row by row. A decision drawn (lineage) isn't a step in the work: it sits in a
// lane above its band's tasks, over the column of the first task it names (its band's), so a drawing can hang it just
// before that task, dated, with its lines down to the tasks it was decided on and led to. Two over one column take two
// lanes. Ideas not approved yet that nothing waits on (looseIn) come after the rest, in a column of their own.
export function layout(
  tasks: Task[],
  { all = false, decisions = [], only }: { all?: boolean; decisions?: Decided[]; only?: ReadonlySet<string> | undefined } = {}
): { bands: Band[]; placed: Placed[]; decided: PlacedDecision[] } {
  const shown = tasks.filter((t) => drawable(t, all, only));
  const byId = new Map(shown.map((t) => [t.id, t]));
  const lines = lineage(shown, decisions);
  // Work that follows from a decision comes no earlier than the work it was decided on.
  const alongside = new Map<string, string[]>();
  for (const line of lines) for (const id of line.led) alongside.set(id, [...(alongside.get(id) ?? []), ...line.on]);
  const depth = new Map<string, number>();
  const depthOf = (t: Task, seen = new Set<string>()): number => {
    const known = depth.get(t.id);
    if (known !== undefined) return known;
    if (seen.has(t.id)) return 0;
    seen.add(t.id);
    const before = t.after.flatMap((id) => byId.get(id) ?? []).map((b) => depthOf(b, seen));
    const beside = (alongside.get(t.id) ?? []).flatMap((id) => byId.get(id) ?? []).map((b) => depthOf(b, seen));
    const d = Math.max(before.length ? 1 + Math.max(...before) : 0, ...beside);
    depth.set(t.id, d);
    return d;
  };
  const journeys = shown.filter((t) => t.kind === "journey");
  const bands: Band[] = [
    ...journeys.map((j) => ({ id: `j${j.id}`, label: `#${j.id} ${j.title}`, journey: j, cols: 0, rows: 0, lanes: 0 })),
    { id: "none", label: "Not in a journey", journey: null, cols: 0, rows: 0, lanes: 0 },
  ];
  // A decision's band is that of the first task it names: the journey itself, the one it's in, or none.
  const first = (line: Lineage): string => [...line.on, ...line.led][0] ?? "";
  const bandOf = (line: Lineage): string => {
    const home = byId.get(first(line));
    const journey = home?.kind === "journey" ? home : journeys.find((j) => j.id === home?.parent);
    return journey ? `j${journey.id}` : "none";
  };
  const placed: Placed[] = [];
  const decided: PlacedDecision[] = [];
  const loose = looseIn(shown, lines);
  for (const band of bands) {
    const members = shown.filter((t) => t.kind !== "journey" && (band.journey ? t.parent === band.journey.id : !t.parent || !byId.has(t.parent)));
    const work = members.filter((m) => !loose.has(m.id));
    const ideas = members.filter((m) => loose.has(m.id));
    const here: Placed[] = [];
    const steps = new Map<number, Task[]>();
    for (const t of work) steps.set(depthOf(t), [...(steps.get(depthOf(t)) ?? []), t]);
    let x = 0;
    if (steps.size === 1 && steps.has(0)) {
      // Nothing between them: row by row, as it reads.
      const across = Math.min(work.length, Math.max(3, Math.ceil(Math.sqrt(2 * work.length))));
      work.sort(claimOrder).forEach((task, i) => here.push({ task, band: band.id, col: i % across, row: Math.floor(i / across), step: 0, loose: false }));
      x = across;
    } else {
      // A column taller than the band should be (about half again as many rows as columns) goes on in the next. A step
      // with nothing in this band still takes its column, so a step is the same column in every band (lines from one
      // band to another run forward) until a tall column wraps.
      const most = Math.max(3, Math.ceil(Math.sqrt(1.5 * work.length)));
      for (let step = 0; step <= Math.max(-1, ...steps.keys()); step++) {
        const column = (steps.get(step) ?? []).sort(claimOrder);
        if (!column.length) {
          x += 1;
          continue;
        }
        column.forEach((task, i) => here.push({ task, band: band.id, col: x + Math.floor(i / most), row: i % most, step, loose: false }));
        x += Math.ceil(column.length / most);
      }
    }
    const tall = Math.max(0, ...here.map((p) => p.row + 1));
    ideas.sort(claimOrder).forEach((task, i) => here.push({ task, band: band.id, col: x, row: i, step: Math.max(0, ...steps.keys()) + 1, loose: true }));
    // Decisions, oldest first, in the gutters before the columns of the first tasks they name (gutters).
    const ours = lines.filter((l) => bandOf(l) === band.id);
    const leads = ours.map((line) => here.find((p) => p.task.id === first(line)));
    const hung = overColumns(
      ours.map((line) => [...line.on, ...line.led].flatMap((id) => here.find((p) => p.task.id === id)?.col ?? [])),
      x
    );
    ours.forEach((line, i) => decided.push({ ...line, band: band.id, col: hung[i]!.col, row: hung[i]!.lane, step: leads[i]?.step ?? 0 }));
    band.lanes = hung.length ? Math.max(...hung.map((h) => h.lane)) + 1 : 0;
    for (const p of here) placed.push({ ...p, row: p.row + band.lanes });
    band.cols = Math.max(1, x + (ideas.length ? 1 : 0));
    band.rows = band.lanes + Math.max(1, tall, ideas.length);
  }
  const used = (b: Band): boolean => placed.some((p) => p.band === b.id) || decided.some((p) => p.band === b.id);
  return { bands: bands.filter((b) => b.journey || used(b)), placed, decided };
}

const label = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

export function betterDiagram(
  tasks: Task[],
  { title, all = false, decisions = [] }: { title: string; all?: boolean; decisions?: Decided[] }
): Record<string, unknown> {
  const { bands, placed, decided } = layout(tasks, { all, decisions });
  const nodes: Record<string, unknown>[] = [];
  let y = 40;
  for (const band of bands) {
    const w = PAD * 2 + band.cols * COL - (COL - W);
    const h = TOP + band.rows * ROW - (ROW - H) + PAD;
    const j = band.journey;
    nodes.push({
      id: band.id,
      label: label(band.label, 60),
      kind: "group",
      icon: j ? ICON.journey : "folder",
      x: 40,
      y,
      w,
      h,
      ...(j ? { description: journeyDue(j, tasks) ? "due its verification" : j.status } : {}),
    });
    for (const p of placed.filter((p) => p.band === band.id)) {
      const t = p.task;
      nodes.push({
        id: `t${t.id}`,
        label: label(`#${t.id} ${t.title}`, 48),
        kind: "service",
        icon: ICON[t.kind],
        x: PAD + p.col * COL,
        y: TOP + p.row * ROW,
        w: W,
        h: H,
        parentId: band.id,
        description: [
          t.status,
          t.severity,
          t.priority === null ? null : `p${t.priority}`,
          t.claim ? `${t.claim.role}@${t.claim.machine}` : null,
          heldLabel(t),
          streamLabel(t),
        ]
          .filter(Boolean)
          .join(" · "),
        ...(t.status === "done" || t.status === "rejected" ? { status: "dark" } : {}),
      });
    }
    // A team decision: the package's own decision card, dated.
    for (const p of decided.filter((p) => p.band === band.id)) {
      const d = p.decision;
      nodes.push({
        id: d.id,
        label: label(`${d.id} ${d.question}`, 48),
        kind: "decision",
        icon: "balance",
        x: PAD + p.col * COL,
        y: TOP + p.row * ROW,
        w: W,
        h: H,
        parentId: band.id,
        description: `team decision · ${decisionWords(d)} → ${label(d.decision, 80)}`,
        date: dayOf(d.at),
        ...(d.review?.verdict === "overturned" ? { status: "retired" } : {}),
      });
    }
    y += h + 40;
  }
  const ids = new Set(placed.map((p) => p.task.id));
  let k = 0;
  const edges = [
    ...placed.flatMap(({ task }) =>
      task.after.filter((id) => ids.has(id)).map((id) => ({ id: `e${++k}`, source: `t${id}`, target: `t${task.id}`, label: "first", style: "dashed" }))
    ),
    ...decided.flatMap((p) => [
      ...p.on.filter((id) => ids.has(id)).map((id) => ({ id: `e${++k}`, source: p.decision.id, target: `t${id}`, label: "decided", style: "solid" })),
      ...p.led.filter((id) => ids.has(id)).map((id) => ({ id: `e${++k}`, source: p.decision.id, target: `t${id}`, label: "led to", style: "solid" })),
    ]),
  ];
  return { version: 1, meta: { title: `${title}: task graph`, routing: "orthogonal", versionTag: new Date().toISOString().slice(0, 10) }, nodes, edges };
}

// --- By level -------------------------------------------------------------------------------------------------------
// The same graph as BetterDiagrams' C1–C4 levels, drilled into rather than laid out at once: the journeys on the top
// level (C1), with a card for the tasks in none; a journey's tasks a level down (C2); and whatever sits inside those
// further down, a level for every `parent`. Each card is placed on its own level, among the cards beside it.

// The card on the top level that holds the tasks in no journey (task ids are numbers).
export const NO_JOURNEY = "none";

export interface LevelCard {
  // The task's id, NO_JOURNEY, or a decision's id (d7).
  id: string;
  task: Task | null;
  // A team decision's card (lineage, above).
  decision?: Lineage;
  // The card it's inside (an id, as above), or null on the top level.
  inside: string | null;
  col: number;
  row: number;
}

// What a task waits on: the tasks it comes after, and those a blocked task waits for (its wait).
const waitsOn = (t: Task): string[] => [...new Set([...t.after, ...(t.wait?.on ?? [])])];

// Where each card goes: inside its parent's card when its parent is shown, a journey in none on the top level, other
// work in none inside NO_JOURNEY. Its column is the longest chain of cards beside it that must come first (one does
// when something in it is waited on by something in the other), its row the order members claim them in; a column
// with more cards than the level should be tall goes on in the next. A decision drawn (lineage) is a card on the level
// of the first task it names, before the tasks it was decided on and the work that follows from it, and after whatever
// those it was decided on come after; at the top of its column.
export function levels(
  tasks: Task[],
  { all = false, decisions = [], only }: { all?: boolean; decisions?: Decided[]; only?: ReadonlySet<string> | undefined } = {}
): LevelCard[] {
  // By id, so the same graph is drawn the same way whatever order the store gives it in.
  const shown = tasks.filter((t) => drawable(t, all, only)).sort((a, b) => Number(a.id) - Number(b.id) || a.id.localeCompare(b.id));
  const byId = new Map(shown.map((t) => [t.id, t]));
  const rank = new Map(shown.map((t, i) => [t.id, i]));
  const parentOf = (t: Task): string | null => (t.parent && t.parent !== t.id && byId.has(t.parent) ? t.parent : null);
  // Parents that lead back to a task are a loop: it's broken at its first task, which leaves its parent; the rest stay.
  const breaksLoop = (t: Task): boolean => {
    const loop = [t.id];
    for (let p = parentOf(t); p && !loop.includes(p); p = parentOf(byId.get(p)!)) loop.push(p);
    return parentOf(byId.get(loop.at(-1)!)!) === t.id && loop.every((id) => rank.get(t.id)! <= rank.get(id)!);
  };
  const insideOf = new Map<string, string | null>();
  for (const t of shown) insideOf.set(t.id, parentOf(t) && !breaksLoop(t) ? parentOf(t) : t.kind === "journey" ? null : NO_JOURNEY);
  const lines = new Map(lineage(shown, decisions).map((line) => [line.decision.id, line]));
  for (const [id, line] of lines) insideOf.set(id, insideOf.get([...line.on, ...line.led][0]!) ?? null);
  const ids = [...byId.keys(), ...([...insideOf.values()].includes(NO_JOURNEY) ? [NO_JOURNEY] : []), ...lines.keys()];
  // The cards from the top level down to a task's own.
  const pathOf = (id: string): string[] => {
    const path = [id];
    for (let at = insideOf.get(id) ?? null; at; at = insideOf.get(at) ?? null) path.unshift(at);
    return path;
  };
  // A dependency, on the level where the two paths part: the card holding the task first waits on the one holding
  // what it's after. None between a card and what's inside it.
  const before = new Map<string, Set<string>>();
  const waits = (id: string, dep: string): void => {
    const [to, from] = [pathOf(id), pathOf(dep)];
    let i = 0;
    while (i < to.length && i < from.length && to[i] === from[i]) i++;
    if (i < to.length && i < from.length) before.set(to[i]!, (before.get(to[i]!) ?? new Set()).add(from[i]!));
  };
  for (const t of shown) for (const dep of waitsOn(t).filter((d) => byId.has(d))) waits(t.id, dep);
  // Work that follows from a decision comes no earlier than the work it was decided on, where both are on one level.
  const alongside = new Map<string, string[]>();
  for (const line of lines.values())
    for (const id of line.led) alongside.set(id, [...(alongside.get(id) ?? []), ...line.on.filter((on) => insideOf.get(on) === insideOf.get(id))]);
  const col = new Map<string, number>();
  const colOf = (id: string, seen = new Set<string>()): number => {
    const known = col.get(id);
    if (known !== undefined) return known;
    if (seen.has(id)) return 0;
    seen.add(id);
    const first = [...(before.get(id) ?? [])];
    const c = Math.max(first.length ? 1 + Math.max(...first.map((b) => colOf(b, seen))) : 0, ...(alongside.get(id) ?? []).map((b) => colOf(b, seen)));
    col.set(id, c);
    return c;
  };
  // The work in the order it's claimed; the tasks in no journey last.
  const order = (a: string, b: string) => (a === NO_JOURNEY ? 1 : b === NO_JOURNEY ? -1 : claimOrder(byId.get(a)!, byId.get(b)!));
  const onLevel = new Map<string, string[]>();
  for (const id of ids) onLevel.set(insideOf.get(id) ?? "", [...(onLevel.get(insideOf.get(id) ?? "") ?? []), id]);
  const loose = looseIn(shown, [...lines.values()]);
  const card = (id: string, col: number, row: number): LevelCard => {
    const line = lines.get(id);
    return { id, task: byId.get(id) ?? null, ...(line ? { decision: line } : {}), inside: insideOf.get(id) ?? null, col, row };
  };
  const cards: LevelCard[] = [];
  for (const members of onLevel.values()) {
    const work = members.filter((id) => !lines.has(id) && !loose.has(id));
    const level: LevelCard[] = [];
    // A level tends to be about twice as wide as it is tall, as a screen is: a taller column wraps into columns side by
    // side, so twenty journeys with nothing between them aren't one strip too long to read.
    const most = Math.max(1, Math.ceil(Math.sqrt((work.length * CARD_COL) / (2 * TASK_ROW))));
    const steps = [...new Set(work.map((id) => colOf(id)))].sort((a, b) => a - b);
    let x = 0;
    if (steps.length === 1) {
      // Nothing on it comes before anything else: row by row, as it reads.
      const across = Math.min(work.length, Math.max(3, Math.ceil(work.length / most)));
      [...work].sort(order).forEach((id, i) => level.push(card(id, i % across, Math.floor(i / across))));
      x = across;
    } else
      for (const c of steps) {
        const column = work.filter((id) => colOf(id) === c).sort(order);
        column.forEach((id, i) => level.push(card(id, x + Math.floor(i / most), i % most)));
        x += Math.ceil(column.length / most);
      }
    // Ideas not approved yet that nothing waits on: in the room the work leaves below its first row, row by row, else
    // in rows of their own under it.
    const across = Math.max(3, x);
    const taken = new Set(level.map((c) => `${c.col},${c.row}`));
    let slot = across;
    members
      .filter((id) => loose.has(id))
      .sort(order)
      .forEach((id) => {
        for (; ; slot++) {
          const [col, row] = [slot % across, Math.floor(slot / across)];
          if (taken.has(`${col},${row}`)) continue;
          taken.add(`${col},${row}`);
          level.push(card(id, col, row));
          slot++;
          return;
        }
      });
    // Decisions in lanes above, before the column of the first task they name on this level, oldest first (gutters).
    // The rest come down by as many lanes.
    const decisionsHere = members.filter((id) => lines.has(id));
    const hung = overColumns(
      decisionsHere.map((id) => {
        const line = lines.get(id)!;
        return [...line.on, ...line.led].flatMap((to) => level.find((c) => c.id === to)?.col ?? []);
      }),
      x
    );
    const lanes = hung.length ? Math.max(...hung.map((h) => h.lane)) + 1 : 0;
    cards.push(...decisionsHere.map((id, i) => card(id, hung[i]!.col, hung[i]!.lane)), ...level.map((c) => ({ ...c, row: c.row + lanes })));
  }
  return cards;
}

// A card's least size; its text wraps and it grows to fit (BetterDiagrams' `wrap`), so rows leave room for that. Narrow
// enough that a journey five steps long fits a laptop's width at a size its titles (CARD_TYPE px) can be read at.
const CARD_W = 260;
const CARD_H = 72;
// Wide gutters: a decision's lines come down the one before the task they go to, each a path of its own.
const CARD_COL = CARD_W + 90;
// A row of work, and a lane of decisions (taller: a question, what was decided, who, the day).
const TASK_ROW = CARD_H + 58;
const LANE_ROW = 200;
// Under a level's lanes, the strip its decisions' lines run along.
const STRIP = 56;
const CARD_TYPE = 15;

// The kinds of card besides BetterDiagrams' own `task`, which the editor is told about (web/components/level-graph.tsx).
export const LEVEL_KINDS = {
  journey: "journey",
  none: "no-journey",
  unapproved: "not-approved",
  question: "question",
  blocked: "blocked",
  waiting: "waiting",
  // What the team decided in the operator's place (not BetterDiagrams' own `decision`, a flowchart's diamond).
  decision: "team-decision",
  // Approved work: ready to build, in progress (built or in review), done.
  ready: "ready",
  progress: "in-progress",
  done: "done",
  // Done, drawn with the queue as where a run of it picks up from (queuedView's `led`): faded.
  lead: "lead-in",
  // Not approved yet, and nothing waits on it (looseIn): an idea, under the work.
  idea: "idea",
  // A piece of the bar over a card on the top level (levelDiagram).
  bar: "bar",
} as const;
// A card's kind is where its work stands, in the key's words (components/graph-key.tsx): ready to build, in progress,
// done, waiting on other work (approved work after anything not done yet), not approved yet, a question, blocked. None
// is the editor's own `task`, whose checks read a plan differently (it would call waiting work blocked).
const KIND_OF: Record<Task["status"], string> = {
  approved: LEVEL_KINDS.ready,
  building: LEVEL_KINDS.progress,
  review: LEVEL_KINDS.progress,
  done: LEVEL_KINDS.done,
  triage: LEVEL_KINDS.unapproved,
  proposed: LEVEL_KINDS.unapproved,
  researching: LEVEL_KINDS.unapproved,
  rejected: LEVEL_KINDS.unapproved,
  question: LEVEL_KINDS.question,
  blocked: LEVEL_KINDS.blocked,
};

// What a task waits on that isn't done: anything it comes after (a journey, work not approved or stopped, work under way,
// or what isn't drawn: rejected, or gone).
export const unfinishedBefore = (t: Task, byId: Map<string, Task>): string[] => t.after.filter((id) => byId.get(id)?.status !== "done");
// Where a task stands, in a few words, the same in every drawing: done, in progress, ready to build, waits on…, not
// approved yet, a question for the operator (`you`: for you), blocked.
export function standingOf(t: Task, byId: Map<string, Task>, you = false): string {
  const before = unfinishedBefore(t, byId);
  switch (t.status) {
    case "done":
      return "done";
    case "building":
      return "in progress";
    case "review":
      return "in review";
    case "approved": {
      if (before.length) return `waits on ${before.map((id) => `#${id}`).join(", ")}`;
      const held = heldForWhole(t, byId);
      if (held) return held.on === "record" ? `waits for journey #${t.parent}'s record` : "waits for the architect's note";
      return "ready to build";
    }
    case "question":
      return `a question for ${you ? "you" : "the operator"}`;
    case "blocked": {
      const why = blockedWhy(t);
      return why ? `blocked ${why.startsWith("until ") ? why : `: ${why}`}`.replace(" : ", ": ") : "blocked";
    }
    case "rejected":
      return "rejected";
    default:
      return t.status === "researching" ? "not approved yet: researching" : "not approved yet";
  }
}

// Why a blocked task is blocked, in a few words: the work it waits for, or the reason it was given.
export function blockedWhy(t: Pick<Task, "wait" | "ask">): string | null {
  if (t.wait?.on.length) return `until ${t.wait.on.map((id) => `#${id}`).join(", ")} ${t.wait.on.length === 1 ? "is" : "are"} done`;
  return t.ask?.reason ? label(t.ask.reason.replace(/\.$/, ""), 60) : null;
}

// The kind of card a task is (LEVEL_KINDS, or BetterDiagrams' own `task`), the same in every drawing: approved work
// waits while anything before it isn't done, or its journey's record isn't (heldForWhole); a status this app doesn't know of can't be said to be ready.
export const cardKind = (t: Task, byId: Map<string, Task>): string =>
  t.status === "approved" && (unfinishedBefore(t, byId).length || heldForWhole(t, byId))
    ? LEVEL_KINDS.waiting
    : (KIND_OF[t.status] ?? LEVEL_KINDS.waiting);

// The graph by level as a BetterDiagrams document: a journey is a card its tasks are drilled into, saying how far it
// has come; a task a card of its status's kind (above), done once merged, in progress while it's built and in review,
// held by the member that claimed it, and saying who it came from (`origin`, in words: originWords unless told); and a
// dependency an arrow from what comes first (dashed for what a blocked task waits on), drawn between the tasks
// themselves (the editor lifts it onto the cards that hold them on the levels above). `href` links each card to the
// task's own page. A decision drawn is a card of its own kind, dated with the day it was made (`day` gives it; in UTC
// unless told), after the work it comes after and with an arrow to each task it was decided on and each that follows
// from it; `decisionHref` links it to its record, and `reviewed` says how the operator reviewed it (as written on the
// record, unless told). Every card's text is whole: it wraps. Work someone is on now (`working`, else atWorkNow), and a
// journey with such work in it, is at work (status "active", which the web app animates). With `queued` (queuedView),
// only the queue and the work under way are drawn, with the task done last before each run of it faded (kind
// LEVEL_KINDS.lead): each journey says how many of its tasks are queued and how many are in progress, a card says what
// comes before it that isn't drawn, and the first a builder would take is tagged Next. With `proposed`, a direction
// proposal's first journeys are drawn dashed, beside the journeys on the top level, each opening the proposal (`href`):
// what accepting it would add.
export function levelDiagram(
  tasks: Task[],
  {
    title,
    all = false,
    href,
    decisions = [],
    decisionHref,
    reviewed,
    day = dayOf,
    origin = originWords,
    you = false,
    queued,
    proposed,
    working,
    now = Date.now(),
  }: {
    title: string;
    all?: boolean;
    href?: (task: Task) => string;
    decisions?: Decided[];
    decisionHref?: (decision: Decided) => string;
    reviewed?: Reviewed;
    day?: (iso: string) => string;
    origin?: (task: Task) => string;
    // Whether the person looking is the operator: work they gave is tagged "You", and a question is "for you".
    you?: boolean;
    queued?: QueuedView | undefined;
    proposed?: { id: string; first: { title: string; does: string }[]; href?: string } | null | undefined;
    // The tasks someone is on now, by id (atWorkNow with what the team reports, from the web app); else those built
    // under a live lease.
    working?: ReadonlySet<string> | undefined;
    // When it's drawn: for whose leases are live, and how long ago the work before the queue was done.
    now?: number;
  }
): Record<string, unknown> {
  const cards = levels(tasks, { all, decisions, only: queued?.ids });
  const made = new Set(cards.filter((c) => c.decision).map((c) => c.id));
  const nodeId = (id: string) => (id === NO_JOURNEY || made.has(id) ? id : `t${id}`);
  const everyTask = new Map(tasks.map((t) => [t.id, t]));
  // A decision hangs in the gutter before the column of the task it names; a level with one over its first column moves
  // over by half a column to make room.
  // A decision hangs straight over its column now: no level needs room made at its left.
  const roomy = new Set<string | null>();
  const loose = looseIn(
    tasks.filter((t) => all || t.status !== "rejected"),
    cards.flatMap((c) => c.decision ?? [])
  );
  const kindOf = (t: Task) => (queued?.led.has(t.id) ? LEVEL_KINDS.lead : loose.has(t.id) ? LEVEL_KINDS.idea : cardKind(t, everyTask));
  // The work someone is on now, and the journeys it's in, at any depth: at work too.
  const busy = new Set(working ?? tasks.filter((t) => atWorkNow(t, { now })).map((t) => t.id));
  for (const t of tasks.filter((k) => busy.has(k.id) && k.kind !== "journey"))
    for (let p = t.parent; p && !busy.has(p) && everyTask.get(p)?.kind === "journey"; p = everyTask.get(p)?.parent ?? null) busy.add(p);
  const inside = (id: string) => cards.filter((c) => c.inside === id && c.task).map((c) => c.task!);
  const decidedIn = (id: string) => cards.filter((c) => c.inside === id && c.decision).length;
  // Work waiting on the operator, as Waiting on you counts it: a question, or work blocked on them.
  const needsYou = (k: Task): boolean => k.kind !== "journey" && (k.status === "question" || (k.status === "blocked" && Boolean(k.ask)));
  // The day of the latest decision drawn inside a card.
  const latestIn = (id: string): string | null => {
    const days = cards.filter((c) => c.inside === id && c.decision).map((c) => c.decision!.decision.at);
    return days.length ? dayWords(days.sort().at(-1)!).replace(/ \d{4}$/, "") : null;
  };
  const reviewIn = (id: string) =>
    cards.filter((c) => c.inside === id && c.decision && c.decision.decision.route === "tell" && !(reviewed ?? written)(c.decision.decision)).length;
  const count = (n: number, one: string, many = `${one}s`) => (n ? `${n} ${n === 1 ? one : many}` : null);
  const where = (n: (k: Task) => boolean, list: Task[]) => list.filter(n).length;
  // How far the work inside a card has come, a line each: done and being built; what's held up; what was decided in it.
  const progress = (list: Task[], decided: number, toReview = 0, latest: string | null = null): string =>
    [
      [count(list.length, "task"), count(decided, "team decision")],
      [
        count(
          where((k) => k.status === "done", list),
          "done",
          "done"
        ) ?? "none done",
        count(
          where((k) => k.status === "building" || k.status === "review", list),
          "in progress",
          "in progress"
        ),
        count(
          where((k) => k.status === "blocked", list),
          "blocked",
          "blocked"
        ),
        count(
          where((k) => KIND_OF[k.status] === LEVEL_KINDS.unapproved && k.status !== "rejected", list),
          "not approved yet",
          "not approved yet"
        ),
      ],
      [
        count(where(needsYou, list), `waiting on ${you ? "you" : "the operator"}`, `waiting on ${you ? "you" : "the operator"}`),
        count(toReview, "decision to review", "decisions to review"),
      ],
      [latest ? `latest decision ${latest}` : null],
    ]
      .map((line) => line.filter(Boolean).join(" · "))
      .filter(Boolean)
      .join("\n");
  // Drawing the queue: how many of a card's tasks are queued and how many under way, and where the queued stand.
  const inQueue = new Set(queued?.queued.map((t) => t.id));
  const queuedIn = (id: string, drawn: Task[]): string => {
    const list = drawn.filter((k) => inQueue.has(k.id));
    return [
      [`${list.length} of ${count(tasksIn(tasks, id), "task") ?? "0 tasks"} queued`, count(where(underWay, drawn), "in progress", "in progress")]
        .filter(Boolean)
        .join(" · "),
      [
        count(
          where((k) => cardKind(k, everyTask) === LEVEL_KINDS.ready, list),
          "ready to build",
          "ready to build"
        ),
        count(
          where((k) => cardKind(k, everyTask) === LEVEL_KINDS.waiting, list),
          "waiting on other work",
          "waiting on other work"
        ),
        count(
          where((k) => KIND_OF[k.status] === LEVEL_KINDS.unapproved, list),
          "not approved yet",
          "not approved yet"
        ),
        count(where(needsYou, list), `waiting on ${you ? "you" : "the operator"}`, `waiting on ${you ? "you" : "the operator"}`),
      ]
        .filter(Boolean)
        .join(" · "),
    ]
      .filter(Boolean)
      .join("\n");
  };
  // A task done last before a run of the queue: how long ago, and the work drawn after it.
  const leadsInto = (t: Task): string => {
    const into = tasks.filter((k) => k.after.includes(t.id) && queued?.ids.has(k.id) && k.kind !== "journey").map((k) => `#${k.id}`);
    return [`done ${agoWords(doneAt(t), now)}`, into.length ? `leads into ${into.join(", ")}` : null].filter(Boolean).join(" · ");
  };
  // The operator's own work wears a tag, so it can be picked out at a glance; the rest says who added it or asked.
  const tagged = (t: Task) =>
    needsYou(t) ? { team: you ? "Needs you" : "Needs the operator" } : originOf(t) === "operator" ? { team: you ? "You" : "Operator" } : {};
  const from = (t: Task) => (originOf(t) === "operator" ? null : origin(t));
  // For each task, the decisions drawn that were about it or that it follows from, by their day.
  const decidedOn = new Map<string, string[]>();
  for (const c of cards)
    if (c.decision) {
      const when = dayWords(c.decision.decision.at).replace(/ \d{4}$/, "");
      for (const id of c.decision.on) decidedOn.set(id, [...(decidedOn.get(id) ?? []), `a decision about it, ${when}`]);
      for (const id of c.decision.led) decidedOn.set(id, [...(decidedOn.get(id) ?? []), `from the ${when} decision`]);
    }
  // Each level's decision lanes, and the strip under them their lines run along; then its rows of work.
  const lanes = new Map<string | null, number>();
  for (const c of cards) if (c.decision) lanes.set(c.inside, Math.max(lanes.get(c.inside) ?? 0, c.row + 1));
  // Where a level's work starts: under its decisions' lanes and the strip (laneTops and rowTops, below, once each card's
  // height is known from its text).
  const laneTops = new Map<string | null, number[]>();
  const rowTops = new Map<string | null, number[]>();
  const top = (inside: string | null) => rowTops.get(inside)?.[0] ?? (lanes.has(inside) ? lanes.get(inside)! * LANE_ROW + STRIP : 0);
  // Ideas (looseIn) under the work.
  const ideasFrom = new Map<string | null, number>();
  for (const c of cards) if (c.task && loose.has(c.id)) ideasFrom.set(c.inside, Math.min(ideasFrom.get(c.inside) ?? Infinity, c.row));
  const spot = new Map(
    cards.map((c) => {
      const row = c.decision ? 0 : c.row - (lanes.get(c.inside) ?? 0);
      const word = 0;
      return [
        c.id,
        {
          x: c.col * CARD_COL + (roomy.has(c.inside) ? CARD_COL / 2 : 0),
          y: c.decision ? c.row * LANE_ROW : top(c.inside) + row * TASK_ROW + word,
        },
      ];
    })
  );

  const nodes = cards.map(({ id, task: t, decision: line, inside: parent }) => {
    const at = {
      parentId: parent === null ? null : nodeId(parent),
      x: spot.get(id)!.x,
      y: spot.get(id)!.y,
      w: CARD_W,
      h: CARD_H,
      wrap: true,
      fontSize: CARD_TYPE,
    };
    if (line) {
      const d = line.decision;
      return {
        id: d.id,
        // Its day is on its chip, and its id is its record's: a d7 beside a #7 would read as the same.
        label: label(d.question, 90),
        kind: LEVEL_KINDS.decision,
        icon: "balance",
        description: [
          `→ ${label(d.decision, 160)}`,
          [dayWords(d.at), decidedBy(d), d.topic, verdictWords((reviewed ?? written)(d), you)].filter(Boolean).join(" · "),
          [
            line.on.length ? `about ${line.on.map((t) => `#${t}`).join(", ")}` : null,
            line.led.length ? `led to ${line.led.map((t) => `#${t}`).join(", ")}` : null,
          ]
            .filter(Boolean)
            .join(" · "),
        ]
          .filter(Boolean)
          .join("\n"),
        ...(!(reviewed ?? written)(d) && d.route === "tell" ? { team: "To review" } : {}),
        date: day(d.at),
        ...(decisionHref ? { url: decisionHref(d) } : {}),
        ...((reviewed ?? written)(d) === "overturned" ? { status: "retired" } : {}),
        ...at,
      };
    }
    if (!t)
      return {
        id: NO_JOURNEY,
        label: "Not in a journey",
        kind: LEVEL_KINDS.none,
        icon: "folder",
        description: queued ? queuedIn(NO_JOURNEY, inside(NO_JOURNEY)) : progress(inside(NO_JOURNEY), decidedIn(NO_JOURNEY), reviewIn(NO_JOURNEY)),
        ...at,
      };
    const common = {
      id: nodeId(id),
      label: label(`#${t.id} ${t.title}`, 90),
      ...(href ? { url: href(t) } : {}),
      ...(t.status === "rejected" ? { status: "retired" } : {}),
      ...at,
    };
    if (t.kind === "journey") {
      const kids = inside(t.id);
      const state = journeyDue(t, tasks) ? "due its verification" : t.status;
      return {
        ...common,
        kind: LEVEL_KINDS.journey,
        icon: ICON.journey,
        description: [
          [state, originOf(t) === "operator" ? (you ? "from you" : "from the operator") : from(t)].filter(Boolean).join(" · "),
          queued
            ? queuedIn(t.id, kids)
            : !kids.length
              ? "no tasks yet"
              : t.status === "done"
                ? count(kids.length, "task")
                : progress(kids, decidedIn(t.id), reviewIn(t.id), latestIn(t.id)),
        ]
          .filter(Boolean)
          .join("\n"),
        ...(busy.has(t.id) && t.status !== "rejected" ? { status: "active" } : {}),
      };
    }
    const kind = kindOf(t);
    // Where it stands and who it came from, in the overview's words; then what kind of work, where that says more.
    const more = [t.kind === "feature" ? null : t.kind, t.severity, heldLabel(t), streamLabel(t)].filter(Boolean).join(" · ");
    return {
      ...common,
      kind,
      icon: ICON[t.kind] ?? "none",
      // Where it stands, unless the card's kind says it (blocked, a question, not approved yet), with why it's blocked;
      // who holds it, in words rather than the editor's tab hanging under the card; who it came from.
      description: [
        [
          queued?.next === t.id ? "next to build" : null,
          kind === LEVEL_KINDS.lead ? leadsInto(t) : null,
          kind === LEVEL_KINDS.blocked
            ? blockedWhy(t)
            : kind === LEVEL_KINDS.waiting
              ? standingOf(t, everyTask, you)
              : t.status === "review"
                ? "in review"
                : t.status === "researching"
                  ? "researching"
                  : null,
          // Held, and someone on it now, for how long; or held with its lease run out.
          t.claim ? heldWords(t.claim, busy.has(t.id), now) : null,
          from(t),
          ...(decidedOn.get(t.id) ?? []),
          ...(queued?.before.get(t.id) ?? []),
        ]
          .filter(Boolean)
          .join(" · "),
        more,
      ]
        .filter(Boolean)
        .join("\n"),
      ...(queued?.next === t.id && !Object.keys(tagged(t)).length ? { team: "Next" } : tagged(t)),
      // Not approved yet: outlined in dashes, as in the overview's drawing. Someone on it now: at work (the web app
      // animates it).
      ...(kind === LEVEL_KINDS.unapproved && t.status !== "rejected" ? { status: "proposed" } : {}),
      ...(busy.has(t.id) ? { status: "active" } : {}),
    };
  });
  // Each row as tall as its tallest card's text needs (the editor wraps it), and a gap under it for the lines that come
  // in over a card's top and the tags on its edge: rows sized to what's in them, with no card running into the next.
  const byNode = new Map(nodes.map((n) => [n.id, n]));
  const tallOf = (c: LevelCard): number => {
    const n = byNode.get(c.decision ? c.id : nodeId(c.id));
    if (!n) return CARD_H;
    const lines = (text: string, per: number) => text.split("\n").reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / per)), 0);
    // A little more than it takes, so the gap under it never closes: the editor's type runs wider than an average.
    // A card with a tag has a row more for it.
    const tag = "team" in n && n.team ? 24 : 0;
    // At work, the asterisk before its title takes about three letters' room.
    const title = `${"status" in n && n.status === "active" ? "   " : ""}${String(n.label)}`;
    return Math.max(CARD_H, Math.round(34 + tag + lines(title, 27) * 19 + (n.description ? lines(String(n.description), 37) * 15.6 : 0)));
  };
  const GAP = 46;
  for (const inside of new Set(cards.map((c) => c.inside))) {
    const here = cards.filter((c) => c.inside === inside);
    const laneCount = lanes.get(inside) ?? 0;
    const laneH = Array.from({ length: laneCount }, (_, l) => Math.max(0, ...here.filter((c) => c.decision && c.row === l).map(tallOf)));
    const laneY = laneH.map((_, l) => laneH.slice(0, l).reduce((sum, h) => sum + h + 24, 0));
    const start = laneCount ? laneY[laneCount - 1]! + laneH[laneCount - 1]! + STRIP : 0;
    const rows = Math.max(0, ...here.filter((c) => !c.decision).map((c) => c.row - laneCount + 1));
    const rowH = Array.from({ length: rows }, (_, r) => Math.max(CARD_H, ...here.filter((c) => !c.decision && c.row - laneCount === r).map(tallOf)));
    const rowY = rowH.map((_, r) => start + rowH.slice(0, r).reduce((sum, h) => sum + h + GAP, 0));
    laneTops.set(inside, laneY);
    rowTops.set(inside, rowY);
    for (const c of here) {
      const y = c.decision ? laneY[c.row]! : rowY[c.row - laneCount]!;
      spot.get(c.id)!.y = y;
      const n = byNode.get(c.decision ? c.id : nodeId(c.id));
      if (n) (n as { y: number }).y = y;
    }
  }
  // Only between two cards neither of which holds the other.
  const holds = new Map(cards.map((c) => [c.id, c.inside]));
  const within = (id: string, outer: string): boolean => {
    for (let at = holds.get(id) ?? null; at; at = holds.get(at) ?? null) if (at === outer) return true;
    return false;
  };
  const apart = (a: string, b: string) => holds.has(a) && holds.has(b) && !within(a, b) && !within(b, a);
  let k = 0;
  // The work reads left to right, so a line leaves a card's right side and comes into the next one's left: never in at
  // the top, behind the card above it.
  const edge = (source: string, target: string, color: string, style = "solid") => ({
    id: `e${++k}`,
    source: nodeId(source),
    target: nodeId(target),
    label: "",
    style,
    color,
    start: { side: "right" },
    end: { side: "left" },
  });
  // Each decision line on a level, in order (by decision, then the task's column and row): its place in the strip and the
  // gutter.
  const pathsOn = (inside: string | null): string[] =>
    cards
      .filter((c) => c.decision && c.inside === inside)
      .sort((a, b) => a.col - b.col || a.row - b.row)
      .flatMap((c) =>
        [...c.decision!.on, ...c.decision!.led]
          .filter((to) => holds.get(to) === inside)
          .sort((a, b) => {
            const [x, y] = [cards.find((q) => q.id === a)!, cards.find((q) => q.id === b)!];
            return x.col - y.col || x.row - y.row;
          })
          .map((to) => `${c.id}>${to}`)
      );
  const edges = cards.flatMap(({ id, task, decision: line }) => {
    // Down from a decision, along the strip under its lane and down the gutter before the task, so it crosses no card:
    // dashed to the tasks it was decided on, solid to the work that follows from it. Each decision on a level has a
    // path of its own, a little apart from the others' in the strip and the gutter; one with another under it leaves
    // by its side and passes it.
    if (line) {
      // The editor's waypoints are on the canvas, where the level opened is drawn from its origin: a card's own place.
      // Every line on a level has a path of its own, start to end: out of its own point along the decision's foot, along
      // its own height in the strip, down its own place in the gutter before the task, into the task's side high up.
      const me = cards.find((c) => c.id === id)!;
      const inside = me.inside;
      const from = spot.get(id)!;
      const over = cards.some((c) => c.decision && c.inside === inside && c.col === me.col && c.row > me.row);
      const mine = [...line.on.map((to) => [to, "dashed"] as const), ...line.led.map((to) => [to, "solid"] as const)].filter(
        ([to]) => apart(id, to) && holds.get(to) === inside
      );
      const down = ([to, style]: readonly [string, string], i: number) => {
        const target = spot.get(to)!;
        const card = cards.find((c) => c.id === to)!;
        // Straight under it, the first card in that column: a short drop, top to top.
        const under = card.col === me.col && !cards.some((c) => !c.decision && c.inside === inside && c.col === card.col && c.row < card.row);
        if (under) return { ...edge(id, to, "violet", style), start: { side: "bottom", t: 0.5 }, end: { side: "top", t: 0.5 }, routing: "orthogonal" };
        const k = pathsOn(inside).indexOf(`${id}>${to}`);
        const strip = top(inside) - STRIP + 10 + k * 9;
        const gutter = target.x - 14 - k * 11;
        // Out of the left of its foot, clear of a tag at its right; into the top of the task, clear of the work's own
        // arrows into its side, over the gap above it.
        // What it was about, from its foot; what it led to, from its right side.
        const t = style === "solid" ? 0.72 + (i % 3) * 0.1 : 0.12 + i * 0.14;
        const into = 0.12 + (k % 4) * 0.08;
        const hook = target.y - 9 - (k % 3) * 5;
        return {
          ...edge(id, to, "violet", style),
          start: over || style === "solid" ? { side: "right", t: over ? t : 0.8 } : { side: "bottom", t },
          end: { side: "top", t: into },
          routing: "orthogonal",
          points: [
            [over || style === "solid" ? from.x + CARD_W + 12 + i * 10 : from.x + CARD_W * t, strip],
            [gutter, strip],
            [gutter, hook],
            [target.x + CARD_W * into, hook],
          ],
        };
      };
      return [
        ...mine.map(down),
        // A task it's tied to on another level: the editor lifts the line onto the card holding it.
        ...[...line.on, ...line.led].filter((to) => apart(id, to) && holds.get(to) !== inside).map((to) => edge(id, to, "violet")),
      ];
    }
    return (task ? waitsOn(task) : [])
      .filter((dep) => apart(dep, id))
      .map((dep) => (task!.after.includes(dep) ? edge(dep, id, "slate") : edge(dep, id, "rose", "dashed")));
  });
  // Curved: lines from two cards don't run together in one channel, as squared ones do.
  // Over each card on the top level, a bar of its work by where it stands, in the key's colours: done, in progress,
  // ready, waiting, a question, blocked, not approved yet. Slim cards of a kind of their own (BAR), which only the
  // stylesheet colours (web/app/globals.css, by their ids).
  const STATES = ["done", "in-progress", "ready", "waiting", "question", "blocked", "not-approved"] as const;
  const stateOf = (k: Task): string => {
    const kind = kindOf(k);
    return kind === LEVEL_KINDS.idea || kind === LEVEL_KINDS.unapproved ? "not-approved" : kind === LEVEL_KINDS.lead ? "done" : kind;
  };
  const bars = cards
    .filter((c) => c.inside === null && !c.decision)
    .flatMap((c) => {
      const kids = inside(c.id).filter((k) => k.status !== "rejected");
      if (!kids.length) return [];
      const at = spot.get(c.id)!;
      let x = at.x;
      return STATES.flatMap((state) => {
        const n = kids.filter((k) => stateOf(k) === state).length;
        if (!n) return [];
        const w = Math.max(8, Math.round((CARD_W * n) / kids.length));
        const bar = {
          id: `bar:${c.id}:${state}`,
          label: "",
          kind: LEVEL_KINDS.bar,
          icon: "none",
          description: "",
          parentId: null,
          x,
          y: at.y - 9,
          w,
          h: 9,
          locked: true,
        };
        x += w;
        return [bar];
      });
    });
  // A proposal's first journeys, to the right of the top level's cards, one under another: not filed until accepted.
  const tops = cards.filter((c) => c.inside === null).map((c) => spot.get(c.id)!);
  const right = (tops.length ? Math.max(...tops.map((t) => t.x)) + CARD_COL : 0) + CARD_COL / 3;
  const topY = tops.length ? Math.min(...tops.map((t) => t.y)) : 0;
  const drafts = (proposed?.first ?? []).map((j, i) => ({
    id: `proposed:${proposed!.id}:${i}`,
    label: label(`Proposed: ${j.title}`, 90),
    kind: LEVEL_KINDS.journey,
    icon: ICON.journey,
    description: `if you accept #${proposed!.id}\n${label(j.does, 160)}`,
    status: "proposed",
    team: "Proposed",
    ...(proposed!.href ? { url: proposed!.href } : {}),
    parentId: null,
    x: right,
    y: topY + i * (CARD_H + 110),
    w: CARD_W,
    h: CARD_H,
    wrap: true,
    fontSize: CARD_TYPE,
  }));
  return { version: 1, meta: { title: `${title}: task graph` }, nodes: [...nodes, ...bars, ...drafts], edges };
}
