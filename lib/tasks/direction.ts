// Direction proposals (docs/plans/direction-proposals.md): when the team has capacity, it proposes where the product
// goes next, put to the operator as one decision. A scope increase keeps the direction and takes on more (a journey, a
// kind of user, a channel); a direction change changes what the product is for, who it serves first, or what matters
// most. Every one comes with keeping on as now, and a smaller step where there is one.
//
// A proposal is a task of its own kind ("direction"), whose proposal is on it (Task.proposal). It's asked for (a6g
// direction ask: the planner, when one is due by directionDue, or the operator, any time), drafted by the innovator's
// direction pass, read by the business lead, weighed by the council (which only advises: the direction is the
// operator's, Article 3), raised to the operator and answered by them on its review page. What they accept is in force
// at once: the planner's context says it until a6g direction done has written it into .a6g/direction.md, in their
// words, and the planner has filed its first journeys as proposals. Nobody claims it: it isn't work to build.
//
// Pure but for the store writes at the end; the commands (lib/commands/direction.ts) and the web app call these.
import { type DirectionSetting, type Grade, GRADES } from "./agreement.ts";
import {
  type Actor,
  type Approval,
  ASK_LIMITS,
  type Ask,
  type Cycle,
  ideasQueued,
  move,
  newTask,
  nowIso,
  OPERATOR,
  Refused,
  type Task,
  withEvent,
  isApproved,
  WITHHELD,
} from "./model.ts";
import { rightRefusal } from "./organisation.ts";
import { type Store, update } from "./store.ts";

export const PROPOSAL_KINDS = ["expand", "change"] as const;
export type ProposalKind = (typeof PROPOSAL_KINDS)[number];
export const PROPOSAL_WORDS: Record<ProposalKind, string> = { expand: "Scope increase", change: "Direction change" };
// What started a direction pass: the queue running thin within the direction, a regular step back after some cycles, a
// day with nothing left to build, or the operator asking.
export const TRIGGERS = ["thin", "cycles", "idle", "asked"] as const;
export type Trigger = (typeof TRIGGERS)[number];
export const OPPORTUNITY_SIZES = ["S", "M", "L"] as const;
export type OpportunitySize = (typeof OPPORTUNITY_SIZES)[number];
// The operator's answer: accept the proposal, accept its smaller step, not now (keep on as now, and no proposal of the
// kind until `until`), or no.
export const DIRECTION_VERDICTS = ["accept", "smaller", "later", "no"] as const;
export type DirectionVerdict = (typeof DIRECTION_VERDICTS)[number];
export const VERDICT_WORDS: Record<DirectionVerdict, string> = {
  accept: "Accepted",
  smaller: "Accepted the smaller step",
  later: "Not now",
  no: "No",
};

export interface Ground {
  ground: string;
  source: string;
}
export interface Opportunity {
  what: string;
  who: string;
  evidence: string;
  size: OpportunitySize;
}
export interface Hazard {
  what: string;
  likelihood: Grade;
  impact: Grade;
  mitigation: string;
}
export interface FirstJourney {
  title: string;
  does: string;
}
// The proposal as the innovator hands it in: the move in a sentence; the part of the direction it changes, quoted, and
// its new wording; why now, from what's built, used and said; what it opens up and what could go wrong (the first risk
// is always what the current plan loses); the journeys it would start with; what it would cost; a smaller step; sources.
export interface Draft {
  kind: ProposalKind;
  headline: string;
  now: string;
  becomes: string;
  why: Ground[];
  opportunities: Opportunity[];
  risks: Hazard[];
  first: FirstJourney[];
  cost: string;
  smaller: { what: string; becomes: string } | null;
  sources: string[];
  by: string;
  at: string;
}
export interface DirectionAnswer {
  verdict: DirectionVerdict;
  // The direction from now on, in the operator's words (accept, smaller): the draft's, or as they edited it.
  wording: string | null;
  // Not now: no proposal until then.
  until: string | null;
  reason: string;
  by: string;
  at: string;
}
export interface Proposal {
  trigger: Trigger;
  // What started it, in words ("two passes brought 3 ideas the planner kept").
  why: string;
  focus: string | null;
  draft: Draft | null;
  business: { read: string; by: string; at: string } | null;
  answer: DirectionAnswer | null;
  // Written into .a6g/direction.md (a6g direction done): when, at which commit, and whether it replaced the words it
  // quoted or was added under the operator's amendments.
  written?: { at: string; commit: string | null; replaced: boolean } | null;
}

export const DIRECTION_LIMITS = {
  headline: 140,
  text: 800,
  line: 280,
  grounds: { min: 2, max: 4 },
  opportunities: { min: 1, max: 4 },
  risks: { min: 1, max: 4 },
  first: { min: 1, max: 4 },
  sources: 12,
  read: 1500,
  reason: 600,
  focus: 200,
} as const;
// At most one proposal a week, unless the operator asks; ideas a pass brought that the planner kept, under which the
// direction is running thin; and the day with nothing to build after which an idle team proposes.
export const DIRECTION_WEEK_MS = 7 * 24 * 60 * 60_000;
export const THIN_KEPT = 2;
export const IDLE_MS = 24 * 60 * 60_000;
// Not now, by default and at most.
export const LATER_DAYS = { standard: 30, max: 365 } as const;

export const isDirection = (t: Pick<Task, "kind">): boolean => t.kind === "direction";
const closed = (t: Task): boolean => t.status === "done" || t.status === "rejected";
// The direction proposals, newest first.
export const proposalsOf = (all: Task[]): Task[] =>
  all.filter(isDirection).sort((a, b) => b.createdAt.localeCompare(a.createdAt) || Number(b.id) - Number(a.id));
// The one under way, if any: one at a time.
export const openProposal = (all: Task[]): Task | null => proposalsOf(all).find((t) => !closed(t)) ?? null;
// The one with the operator now, not yet answered: what the team's pages put in front of them.
export const proposalWaiting = (all: Task[]): Task | null =>
  proposalsOf(all).find((t) => t.status === "question" && t.proposal?.draft && !t.proposal.answer) ?? null;
// Accepted, and not yet written into the direction: in force all the same.
export const proposalAccepted = (all: Task[]): Task | null =>
  proposalsOf(all).find((t) => isApproved(t) && (t.proposal?.answer?.verdict === "accept" || t.proposal?.answer?.verdict === "smaller")) ?? null;

const clip = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max - 1)}…` : text);
const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim();
const DAY = (iso: string): string => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? iso.slice(0, 10)
    : d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
};

// --- The draft -------------------------------------------------------------------------------------------------------

const said = (value: unknown, name: string, max: number, problems: string[]): string => {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text) problems.push(`${name}: say it`);
  else if (text.length > max) problems.push(`${name}: keep it to ${max} characters (it's ${text.length})`);
  return text;
};
const listOf = (value: unknown, name: string, { min, max }: { min: number; max: number }, problems: string[]): unknown[] => {
  const list = Array.isArray(value) ? value : [];
  if (list.length < min || list.length > max) problems.push(`${name}: ${min === max ? min : `${min} to ${max}`} of them (there are ${list.length})`);
  return list.slice(0, max);
};
const gradeOf = (value: unknown, name: string, problems: string[]): Grade => {
  if (typeof value === "string" && (GRADES as readonly string[]).includes(value)) return value as Grade;
  problems.push(`${name}: ${GRADES.join(", ")}`);
  return "medium";
};

// A draft from what the innovator wrote (a JSON file), or every problem with it at once.
export function draftFrom(input: unknown, by: string, at = nowIso()): Draft | { problems: string[] } {
  const raw = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const problems: string[] = [];
  const L = DIRECTION_LIMITS;
  const kind = raw["kind"];
  if (!(PROPOSAL_KINDS as readonly unknown[]).includes(kind)) problems.push(`kind: "expand" (a scope increase) or "change" (a direction change)`);
  const headline = said(raw["headline"], "headline", L.headline, problems);
  const now = said(raw["now"], "now (the part of the direction it changes, quoted from .a6g/direction.md)", L.text, problems);
  const becomes = said(raw["becomes"], "becomes (the proposed wording)", L.text, problems);
  if (now && becomes && oneLine(now) === oneLine(becomes)) problems.push("becomes: it's the same as now");
  const why = listOf(raw["why"], "why (the grounds, each with its source)", L.grounds, problems).map((g, i) => {
    const r = (g ?? {}) as Record<string, unknown>;
    return { ground: said(r["ground"], `why[${i}].ground`, L.line, problems), source: said(r["source"], `why[${i}].source`, L.line, problems) };
  });
  const opportunities = listOf(raw["opportunities"], "opportunities", L.opportunities, problems).map((o, i) => {
    const r = (o ?? {}) as Record<string, unknown>;
    const size = r["size"];
    if (!(OPPORTUNITY_SIZES as readonly unknown[]).includes(size)) problems.push(`opportunities[${i}].size: S, M or L`);
    return {
      what: said(r["what"], `opportunities[${i}].what`, L.line, problems),
      who: said(r["who"], `opportunities[${i}].who`, L.line, problems),
      evidence: said(r["evidence"], `opportunities[${i}].evidence`, L.line, problems),
      size: ((OPPORTUNITY_SIZES as readonly unknown[]).includes(size) ? size : "M") as OpportunitySize,
    };
  });
  const risks = listOf(raw["risks"], "risks (the first is what the current plan loses)", L.risks, problems).map((h, i) => {
    const r = (h ?? {}) as Record<string, unknown>;
    return {
      what: said(r["what"], `risks[${i}].what`, L.line, problems),
      likelihood: gradeOf(r["likelihood"], `risks[${i}].likelihood`, problems),
      impact: gradeOf(r["impact"], `risks[${i}].impact`, problems),
      mitigation: said(r["mitigation"], `risks[${i}].mitigation`, L.line, problems),
    };
  });
  const first = listOf(raw["first"], "first (the journeys it would start with)", L.first, problems).map((j, i) => {
    const r = (j ?? {}) as Record<string, unknown>;
    return { title: said(r["title"], `first[${i}].title`, 90, problems), does: said(r["does"], `first[${i}].does`, L.line, problems) };
  });
  const cost = said(raw["cost"], "cost (journeys and tasks, and the share of the budget at the team's pace)", L.line, problems);
  let smaller: Draft["smaller"] = null;
  if (raw["smaller"] !== undefined && raw["smaller"] !== null) {
    const r = raw["smaller"] as Record<string, unknown>;
    smaller = { what: said(r["what"], "smaller.what", L.line, problems), becomes: said(r["becomes"], "smaller.becomes", L.text, problems) };
  }
  const sources = (Array.isArray(raw["sources"]) ? raw["sources"] : []).map((x) => String(x ?? "").trim()).filter(Boolean);
  if (!sources.length) problems.push("sources: every source the case leans on");
  if (sources.length > L.sources) problems.push(`sources: at most ${L.sources}`);
  if (problems.length) return { problems };
  return {
    kind: kind as ProposalKind,
    headline: oneLine(headline),
    now,
    becomes,
    why,
    opportunities,
    risks,
    first,
    cost: oneLine(cost),
    smaller,
    sources: sources.slice(0, L.sources),
    by,
    at,
  };
}

// The question's options, in order: the proposal, its smaller step where there is one, and keeping on as now (last).
export function directionOptions(draft: Draft): string[] {
  return [
    clip(`${PROPOSAL_WORDS[draft.kind]}: ${draft.headline}`, ASK_LIMITS.option),
    ...(draft.smaller ? [clip(`The smaller step: ${draft.smaller.what}`, ASK_LIMITS.option)] : []),
    "Keep going as now",
  ];
}
// What the operator's verdict takes, of those options, by letter.
export function optionOfVerdict(draft: Draft, verdict: DirectionVerdict): string {
  const options = directionOptions(draft);
  const key = (i: number) => String.fromCharCode(97 + i);
  if (verdict === "accept") return key(0);
  if (verdict === "smaller" && draft.smaller) return key(1);
  return key(options.length - 1);
}

// The proposal in words: the task's body, which the inbox, an email and the task's page show, and the question's
// reason, which a council's seats read.
export function proposalText(proposal: Proposal, { short = false }: { short?: boolean } = {}): string {
  const d = proposal.draft;
  if (!d)
    return [
      `A direction pass: the team proposes where the product goes next, as one decision for the operator.`,
      `Started because ${proposal.why}.`,
      proposal.focus ? `Focus: ${proposal.focus}.` : null,
      `The innovator drafts it (a6g direction draft), the business lead reads it, the council weighs it, and it reaches the operator to answer.`,
    ]
      .filter(Boolean)
      .join("\n");
  const n = short ? 2 : 4;
  return [
    `${PROPOSAL_WORDS[d.kind]}: ${d.headline}`,
    "",
    `The direction today: "${short ? clip(oneLine(d.now), 300) : d.now}"`,
    `Proposed: "${short ? clip(oneLine(d.becomes), 300) : d.becomes}"`,
    "",
    "Why now:",
    ...d.why.slice(0, n).map((g) => `- ${g.ground} (${g.source})`),
    "",
    "Opportunities:",
    ...d.opportunities.slice(0, n).map((o) => `- ${o.what}, for ${o.who} (${o.size}): ${o.evidence}`),
    "",
    "Risks:",
    ...d.risks.slice(0, n).map((r) => `- ${r.what} (likely ${r.likelihood}, impact ${r.impact}): ${r.mitigation}`),
    "",
    `First journeys: ${d.first.map((j) => j.title).join("; ")}.`,
    `Cost: ${d.cost}`,
    d.smaller ? `The smaller step: ${d.smaller.what}` : null,
    proposal.business ? `\nThe business lead: ${short ? clip(oneLine(proposal.business.read), 400) : proposal.business.read}` : null,
    short ? null : `\nSources: ${d.sources.join("; ")}`,
    short ? null : `\nStarted because ${proposal.why}.`,
  ]
    .filter((line) => line !== null)
    .join("\n");
}

// --- When one is due -------------------------------------------------------------------------------------------------

// What the planner's context knows of the team: its setting and mode, the ideas queue's minimum (null: no innovator),
// innovators at work, the innovator's last pass, whether the budget has room only for what's under way, its cycles and
// since when it has been idle (null: it isn't).
export interface DirectionState {
  setting: DirectionSetting;
  mode: "finish" | "cycles";
  min: number | null;
  running: number | null;
  lastPass: { started: string; ended: string } | null;
  budgetBound: boolean;
  cycles: Cycle[];
  idleSince: string | null;
}

// The ideas the innovator or the business lead filed between two moments that weren't rejected: what a pass brought.
const keptBetween = (all: Task[], from: string, to: string): number =>
  all.filter(
    (t) =>
      t.kind === "feature" && (t.by === "innovator" || t.by === "business-lead") && t.createdAt >= from && t.createdAt <= to && t.status !== "rejected"
  ).length;
// A "not now" in force: no proposal until it ends.
export function heldUntil(all: Task[], now = Date.now()): string | null {
  const until = proposalsOf(all)
    .map((t) => (t.proposal?.answer?.verdict === "later" ? t.proposal.answer.until : null))
    .filter((u): u is string => Boolean(u) && Date.parse(u!) > now)
    .sort()
    .at(-1);
  return until ?? null;
}

// Whether a direction pass is due, and why, or what holds it (`held`), or neither (null): computed, so the planner asks
// for one only when it is (a6g direction ask checks it again).
export function directionDue(
  all: Task[],
  state: DirectionState,
  now = Date.now()
): { trigger: Exclude<Trigger, "asked">; why: string } | { held: string } | null {
  if (state.setting.reviews !== "on") return null;
  const last = proposalsOf(all)[0];
  const due = ((): { trigger: Exclude<Trigger, "asked">; why: string } | null => {
    // The queue running thin within the direction: under the minimum, with no innovator at work, and the last pass
    // brought fewer than THIN_KEPT ideas the planner kept; or, over two weeks, most of what was filed was rejected.
    if (state.min !== null && !state.running) {
      const queued = ideasQueued(all).length;
      const pass = state.lastPass;
      if (queued < state.min && pass) {
        const kept = keptBetween(all, pass.started, new Date(Date.parse(pass.ended) + 30 * 60_000).toISOString());
        if (kept < THIN_KEPT)
          return {
            trigger: "thin",
            why: `the ideas queue is at ${queued}, under the ${state.min} the team keeps, and the last innovation pass brought ${kept === 0 ? "no idea" : `${kept} idea${kept === 1 ? "" : "s"}`} the planner kept`,
          };
      }
      const since = new Date(now - 14 * 24 * 60 * 60_000).toISOString();
      const filed = all.filter((t) => t.kind === "feature" && (t.by === "innovator" || t.by === "business-lead") && t.createdAt >= since);
      const rejected = filed.filter((t) => t.status === "rejected").length;
      if (filed.length >= 5 && rejected * 2 > filed.length)
        return {
          trigger: "thin",
          why: `of the ${filed.length} ideas filed in the last two weeks, ${rejected} were rejected: the direction is running thin`,
        };
    }
    // A regular step back: `every` cycles closed since the last proposal, the latest with a journey done.
    if (state.mode === "cycles") {
      const since = last?.createdAt ?? "";
      const closedSince = state.cycles.filter((c) => c.at > since).sort((a, b) => a.at.localeCompare(b.at));
      const latest = closedSince.at(-1);
      const journey = latest?.done.find((id) => all.find((t) => t.id === id)?.kind === "journey");
      if (closedSince.length >= state.setting.every && journey)
        return {
          trigger: "cycles",
          why: `${closedSince.length} cycles have closed since ${last ? "the last direction pass" : "the team began"}, the latest with journey #${journey} done: a step back is due`,
        };
    }
    // A day with nothing left to build.
    if (state.idleSince && now - Date.parse(state.idleSince) >= IDLE_MS)
      return { trigger: "idle", why: `the team has had nothing to build since ${DAY(state.idleSince)}` };
    return null;
  })();
  if (!due) return null;
  // What holds one that would be due: one at a time, the operator's not now, one a week, and the budget.
  const open = openProposal(all);
  if (open) return { held: `#${open.id} is under way` };
  const held = heldUntil(all, now);
  if (held) return { held: `one would be due (${due.why}), but the operator said not now until ${DAY(held)}` };
  if (last && now - Date.parse(last.createdAt) < DIRECTION_WEEK_MS)
    return { held: `one would be due (${due.why}), but the last was asked for on ${DAY(last.createdAt)}: one a week at most` };
  if (state.budgetBound) return { held: `one would be due (${due.why}), but the budget has room only for the work under way` };
  return due;
}

// The direction proposals in the planner's context: what's due, the one under way and what's next for it, and one
// accepted and not yet written down, which is in force now.
export function directionContext(
  all: Task[],
  state: DirectionState,
  { council = false, now = Date.now() }: { council?: boolean; now?: number } = {}
): string | null {
  const lines: string[] = [];
  const accepted = proposalAccepted(all);
  if (accepted?.proposal?.answer) {
    const a = accepted.proposal.answer;
    lines.push(
      `The operator accepted #${accepted.id}${a.verdict === "smaller" ? "'s smaller step" : ""} on ${DAY(a.at)}, and it's in force now: the direction from now on is "${clip(oneLine(a.wording ?? ""), 600)}". Work to it from this turn. Then: a6g direction done ${accepted.id} (it writes it into .a6g/direction.md in their words, and commits it), and file its first journeys as proposals (${(accepted.proposal.draft?.first ?? []).map((j) => j.title).join("; ") || "as its draft names them"}), each through the gate and the approver.`
    );
  }
  const open = openProposal(all);
  if (open && open !== accepted) {
    const p = open.proposal;
    if (open.status === "researching" && !p?.draft)
      lines.push(
        `Direction pass #${open.id} (${p?.trigger === "asked" ? "the operator asked for it" : p?.why}): ${state.running ? "an innovator is at work; if it isn't on it, start one once it's done" : `start the innovator now, briefed "a direction pass on task ${open.id}"`}.`
      );
    else if (open.status === "researching" && p?.draft)
      lines.push(
        `Direction pass #${open.id} is drafted: check every source its case leans on (a6g direction show ${open.id}).${p.business ? "" : ` Where the team has a business lead, start it, briefed "a business read of direction proposal ${open.id}"; nothing waits for it past that read.`} Then ${council ? `open a council on it (a6g council open ${open.id}: its topic, headline, options and reason are the proposal's), which advises and raises it to the operator when it closes` : `raise it to the operator: a6g direction raise ${open.id} --recommend "<the option you'd take, and why>"`}. Withdraw it instead if it doesn't hold up: a6g task status ${open.id} rejected --reason "…".`
      );
    else if (open.status === "question")
      lines.push(`Direction proposal #${open.id} is with the operator: the team goes on in the current direction meanwhile.`);
  }
  const due = directionDue(all, state, now);
  if (due && "trigger" in due)
    lines.push(
      `A direction pass is due: ${due.why}. Ask for it (a6g direction ask --why "…"), then start the innovator, briefed "a direction pass on task <id>". It proposes a bigger scope or a new direction as one decision for the operator; nothing waits for it.`
    );
  else if (due && "held" in due && !open) lines.push(`No direction pass yet: ${due.held}.`);
  return lines.length
    ? `Direction proposals (${state.setting.reviews === "on" ? "on" : state.setting.reviews === "asked" ? "only when the operator asks" : "off"}): ${lines.join(" ")}`
    : null;
}

// --- Writing them ----------------------------------------------------------------------------------------------------

const event = (t: Task, by: Actor, what: string, from?: string, to?: string): Task => withEvent(t, by, what, from && to ? { from, to } : {});
const getDirection = async (store: Store, id: string): Promise<Task> => {
  const task = await store.tasks.get(id.replace(/^#/, ""));
  if (!task) throw new Refused(`no task ${id}`);
  if (!isDirection(task)) throw new Refused(`#${task.id} isn't a direction proposal (it's ${task.kind} work)`);
  return task;
};

// Asks for a direction pass: the operator any time (one at a time), the planner only when one is due. Resolves to the
// new task.
export async function askDirection(
  store: Store,
  team: string,
  {
    who,
    focus = null,
    why = null,
    state,
    now = Date.now(),
  }: { who: Actor; focus?: string | null; why?: string | null; state: DirectionState; now?: number }
): Promise<Task> {
  if (who !== OPERATOR && who !== "planner") throw new Refused(`the planner asks for a direction pass (or the operator does); you're the ${who}`);
  const all = await store.tasks.all();
  const open = openProposal(all);
  if (open) throw new Refused(`#${open.id} is a direction proposal under way (${open.status}): one at a time`);
  const aim = focus?.trim() ? clip(oneLine(focus), DIRECTION_LIMITS.focus) : null;
  let trigger: Trigger = "asked";
  let reason = "the operator asked for one";
  if (who !== OPERATOR) {
    if (state.setting.reviews === "off") throw new Refused("the operator turned direction proposals off in their working agreement");
    if (state.setting.reviews === "asked") throw new Refused("under the working agreement only the operator asks for a direction pass");
    const due = directionDue(all, state, now);
    if (!due) throw new Refused("no direction pass is due: the queue isn't running thin, no step back is due and the team has work");
    if ("held" in due) throw new Refused(`no direction pass now: ${due.held}`);
    trigger = due.trigger;
    reason = due.why;
  } else if (why?.trim()) reason = oneLine(why);
  const proposal: Proposal = { trigger, why: reason, focus: aim, draft: null, business: null, answer: null };
  const title = aim ? `Direction proposal: ${clip(aim, 80)}` : "Direction proposal: where the product goes next";
  const fields = newTask({ team, title, kind: "direction", status: "researching", by: who, body: proposalText(proposal) });
  return store.tasks.create({ ...fields, proposal });
}

// The innovator's draft (or the planner's, again), while the proposal is still being worked on.
export async function draftDirection(store: Store, id: string, input: unknown, who: Actor): Promise<Task> {
  if (who !== "innovator" && who !== "planner") throw new Refused(`the innovator drafts a direction proposal; you're the ${who}`);
  const task = await getDirection(store, id);
  const draft = draftFrom(input, who);
  if ("problems" in draft) throw new Refused(`the draft isn't complete:\n- ${draft.problems.join("\n- ")}`);
  return update(store.tasks, task.id, (t) => {
    if (t.status !== "researching") throw new Refused(`#${t.id} is ${t.status}: it was raised already, so its draft stays as the operator reads it`);
    const proposal: Proposal = { ...(t.proposal as Proposal), draft };
    return event(
      { ...t, proposal, title: `Direction proposal: ${clip(draft.headline, 100)}`, body: proposalText(proposal) },
      who,
      `drafted: ${clip(draft.headline, 120)}`
    );
  });
}

// The business lead's read: who gains and who pays, the measure, how it would be told, the opportunities ranked.
export async function readDirection(store: Store, id: string, text: string, who: Actor): Promise<Task> {
  if (who !== "business-lead" && who !== "planner") throw new Refused(`the business lead reads a direction proposal; you're the ${who}`);
  const read = text.trim();
  if (!read) throw new Refused('say your read: --text "…"');
  if (read.length > DIRECTION_LIMITS.read) throw new Refused(`keep the read to ${DIRECTION_LIMITS.read} characters`);
  const task = await getDirection(store, id);
  return update(store.tasks, task.id, (t) => {
    if (t.status !== "researching" || !t.proposal?.draft)
      throw new Refused(`#${t.id} ${t.proposal?.draft ? `is ${t.status}` : "has no draft yet"}: a read goes on a draft before it's raised`);
    const proposal: Proposal = { ...t.proposal, business: { read, by: who, at: nowIso() } };
    return event({ ...t, proposal, body: proposalText(proposal) }, who, "the business lead read it");
  });
}

// The question a proposal is raised as: its headline, its options and its case, always the operator's.
export function directionAsk(task: Task, { by, recommendation, council }: { by: string; recommendation: string; council?: string }): Ask {
  const draft = task.proposal?.draft;
  if (!draft || !task.proposal) throw new Refused(`#${task.id} has no draft yet`);
  return {
    reason: proposalText(task.proposal, { short: true }),
    recommendation,
    by,
    at: nowIso(),
    headline: clip(draft.headline, ASK_LIMITS.headline),
    options: directionOptions(draft),
    topic: "direction",
    stakes: "high",
    confidence: "medium",
    rule: "a direction proposal is always the operator's (Article 3)",
    ...(council ? { council } : {}),
  };
}

// The planner raises a drafted proposal to the operator itself, on a team with no council (one with a council raises it
// when the council closes: a6g council open).
export async function raiseDirection(
  store: Store,
  id: string,
  { who, recommendation, council }: { who: Actor; recommendation: string; council: boolean }
): Promise<Task> {
  if (who !== "planner") throw new Refused(`the planner raises a direction proposal; you're the ${who}`);
  const task = await getDirection(store, id);
  if (council && !task.council?.outcome)
    throw new Refused(`this team has a council: open one on it (a6g council open ${task.id}), which advises and raises it to the operator when it closes`);
  const recommend = recommendation.trim();
  if (!recommend) throw new Refused('say which option you would take, and why: --recommend "(a) … because …"');
  if (recommend.length > ASK_LIMITS.recommendation) throw new Refused(`keep --recommend to ${ASK_LIMITS.recommendation} characters`);
  const all = await store.tasks.all();
  return update(store.tasks, task.id, (t) =>
    move(
      t,
      "question",
      "status",
      "planner",
      { all },
      { fields: { ask: directionAsk(t, { by: "planner", recommendation: recommend }) }, why: "a direction proposal, for the operator" }
    )
  );
}

// The operator's answer. Accepting (the proposal, or its smaller step) puts its wording in force at once, as they left
// it or edited it; not now holds off another proposal until `until`; no says why, for the next pass. `seen` is when the
// draft they read was handed in: one the team changed since is refused, never answered unread.
export async function answerDirection(
  store: Store,
  id: string,
  {
    who,
    verdict,
    wording = null,
    until = null,
    reason = "",
    seen,
    now = Date.now(),
    approvals = [],
  }: {
    who: Actor;
    verdict: DirectionVerdict;
    wording?: string | null;
    until?: string | null;
    reason?: string;
    seen?: string | undefined;
    now?: number;
    // Whose answer this is, where the team's organisation says who sets the direction.
    approvals?: Approval[] | undefined;
  }
): Promise<Task> {
  if (who !== OPERATOR) throw new Refused("only the operator answers a direction proposal");
  if (!(DIRECTION_VERDICTS as readonly string[]).includes(verdict)) throw new Refused(`answer ${DIRECTION_VERDICTS.join(", ")}`);
  const withheld = rightRefusal(await store.organisation(), "direction", approvals, new Date(now).toISOString(), {
    one: verdict !== "accept" && verdict !== "smaller",
  });
  if (withheld) throw new Refused(withheld);
  const why = reason.trim();
  if (why.length > DIRECTION_LIMITS.reason) throw new Refused(`keep the reason to ${DIRECTION_LIMITS.reason} characters`);
  let holdUntil: string | null = null;
  if (verdict === "later") {
    const days = until === null || until === "" ? LATER_DAYS.standard : /^\d+$/.test(until) ? Number(until) : null;
    const at = days !== null ? now + days * 24 * 60 * 60_000 : Date.parse(until ?? "");
    if (Number.isNaN(at) || at <= now) throw new Refused("not now until when? A number of days, or a day to come");
    if (at - now > LATER_DAYS.max * 24 * 60 * 60_000) throw new Refused(`not now for at most ${LATER_DAYS.max} days`);
    holdUntil = new Date(at).toISOString();
  }
  const task = await getDirection(store, id);
  return update(store.tasks, task.id, (t) => {
    const draft = t.proposal?.draft;
    if (t.status !== "question" || !draft || !t.proposal)
      throw new Refused(
        `#${t.id} isn't with you now (it's ${t.status}${t.proposal?.answer ? `, answered: ${VERDICT_WORDS[t.proposal.answer.verdict]}` : ""})`
      );
    if (seen !== undefined && seen !== draft.at) throw new Refused(`the team changed #${t.id}'s proposal since you read it: read it again, then answer`);
    if (verdict === "smaller" && !draft.smaller) throw new Refused(`#${t.id} has no smaller step: accept it, or say not now or no`);
    const words =
      verdict === "accept" || verdict === "smaller" ? (wording?.trim() || (verdict === "smaller" ? draft.smaller!.becomes : draft.becomes)).trim() : null;
    if (words !== null && words.length > DIRECTION_LIMITS.text * 2) throw new Refused(`keep the wording to ${DIRECTION_LIMITS.text * 2} characters`);
    const at = nowIso();
    const answer: DirectionAnswer = { verdict, wording: words, until: holdUntil, reason: why, by: OPERATOR, at };
    const to = verdict === "accept" || verdict === "smaller" ? "approved" : "rejected";
    const key = optionOfVerdict(draft, verdict);
    const text =
      verdict === "later"
        ? `Not now: keep going as now. No direction proposal before ${DAY(holdUntil!)}.${why ? ` ${why}` : ""}`
        : verdict === "no"
          ? `No: keep going as now.${why ? ` ${why}` : ""}`
          : `${VERDICT_WORDS[verdict]}. The direction from now on: "${words}"${why ? ` ${why}` : ""}`;
    const answered: Task = {
      ...t,
      status: to,
      proposal: { ...t.proposal, answer },
      ...(to === "approved" ? { approval: { by: OPERATOR, at, note: clip(text, 240), ...(approvals.length ? { people: approvals } : {}) } } : {}),
      notes: [...t.notes, { at, by: OPERATOR, text, kind: "answer", topic: "direction" }],
      ask: null,
    };
    // The history line the watchdog passes on to the planner (answer.ts decisionsSince), saying what they took.
    return event(answered, OPERATOR, `question → ${to}: their answer took (${key}) ${clip(text.replace(/\s+/g, " "), 200)}`, "question", to);
  });
}

// The operator's accepted wording in the direction's own file: in place of the words the proposal quoted, where they're
// there once, else under the operator's amendments at its end, dated and numbered.
export function amendedDirection(file: string, task: Pick<Task, "id" | "proposal">, at = nowIso()): { text: string; replaced: boolean } {
  const answer = task.proposal?.answer;
  const draft = task.proposal?.draft;
  if (!answer?.wording || !draft) throw new Refused(`#${task.id} has no accepted wording to write`);
  const quoted = answer.verdict === "smaller" ? null : draft.now.trim();
  const note = `Amended by the operator on ${DAY(at)}: they accepted direction proposal #${task.id} (${PROPOSAL_WORDS[draft.kind].toLowerCase()}${answer.verdict === "smaller" ? ", its smaller step" : ""}).`;
  if (quoted && file.split(quoted).length === 2) {
    const text = file.replace(quoted, answer.wording.trim());
    return { text: `${text.replace(/\s*$/, "")}\n\n<!-- ${note} -->\n`, replaced: true };
  }
  const heading = "## Amended by the operator";
  const entry = `### ${DAY(at)}: #${task.id}, ${PROPOSAL_WORDS[draft.kind].toLowerCase()}\n\n${answer.wording.trim()}\n\n_${note}_`;
  const base = file.replace(/\s*$/, "");
  return { text: base.includes(heading) ? `${base}\n\n${entry}\n` : `${base}\n\n${heading}\n\n${entry}\n`, replaced: false };
}

// Marks an accepted proposal written: once a6g direction done has put it in .a6g/direction.md (at `commit`).
export async function doneDirection(
  store: Store,
  id: string,
  { who, commit, replaced }: { who: Actor; commit: string | null; replaced: boolean }
): Promise<Task> {
  if (who !== "planner" && who !== OPERATOR) throw new Refused(`the planner writes an accepted direction; you're the ${who}`);
  const task = await getDirection(store, id);
  return update(store.tasks, task.id, (t) => {
    if (t.status !== "approved" || !t.proposal?.answer?.wording)
      throw new Refused(`#${t.id} is ${t.status}: only a proposal the operator accepted is written into the direction`);
    if (t[WITHHELD]) throw new Refused(t[WITHHELD]);
    const at = nowIso();
    return event(
      { ...t, status: "done", proposal: { ...t.proposal, written: { at, commit, replaced } } },
      who,
      `approved → done: written into .a6g/direction.md${commit ? ` at ${commit.slice(0, 9)}` : ""}`,
      "approved",
      "done"
    );
  });
}
