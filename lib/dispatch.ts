// What a team's map (lib/handoffs.ts) makes due now, and who takes each: worked out afresh from the task graph, the
// verdicts and the merges every time, never kept as a queue of its own, so a run that was missed, or stopped half way,
// loses nothing. Pure: lib/dispatcher.ts gathers what it reads and does what it says.
//
// Each due has a key that names the work and the commit it's about ("review:12:4c5d6e7"). Something is done once per
// key: a start is remembered by its member (lib/members.ts), everything else in the ledger (dispatch.jsonl), so a run
// that sees the same state again starts nothing twice.
import {
  builtIn,
  type Check,
  checksFor,
  type Decider,
  everyMinutes,
  type Facts,
  type Handoffs,
  JOBS,
  MAIN,
  type Mode,
  RELEASE_EVENTS,
  type Route,
  routeOf,
  startOf,
  stepOf,
  WHILE_PAUSED,
  wordsOf,
} from "./handoffs.ts";
import type { MemberNow } from "./members.ts";
import type { Start } from "./pace.ts";
import { cycleName, type Preview, previewDues, type PreviewFacts, previewOf, waitsForPreview } from "./release/previews.ts";
import { phaseOf } from "./tasks/council.ts";
import { type Hold, holdRefusal } from "./tasks/controls.ts";
import { renameFiles } from "./lanes.ts";
import { isWhole, unfinishedWhole } from "./tasks/journey.ts";
import {
  asksForIdeas,
  awaitingBusinessRead,
  claimRefusal,
  conflictOf,
  finished,
  givenBackAt,
  heldWords,
  ideasQueued,
  isHeld,
  journeyDue,
  needsSecurity,
  type Risk,
  sentBack,
  type Task,
  isApproved,
  MERGE,
  WATCHDOG,
} from "./tasks/model.ts";
import { hash } from "./util.ts";
import type { Device, Unwalked } from "./walks.ts";

// A verdict and a merge's result, as their files under .a6g/run/state hold them.
export interface Judged {
  verdict: string;
  sha: string;
  risk?: string | undefined;
  security?: boolean | undefined;
  // What a check of the team's own said.
  note?: string | undefined;
  at: string;
}
export interface Merged {
  result: string;
  message: string;
  sha: string;
  at: string;
}
// A task's branch in review, as git and those files have it.
export interface BranchFacts {
  review: Judged | null;
  security: Judged | null;
  checks: Record<string, Judged>;
  merge: Merged | null;
  // In the merge queue now: queued since this hand-in, by a process that's still there, with no result yet.
  queued: boolean;
  // The files it changes, as git has them; what the task said it would touch, where git couldn't say.
  files?: string[];
  // Whether it needs a reviewer (lib/branches.ts), and the approved commit its tip is only a rebase of, if one is.
  needsReview: boolean;
  rebasedFrom: string | null;
  // Set when git couldn't say: nothing is done about the branch, and the planner hears.
  unread?: string;
}

export interface LedgerEntry {
  at: string;
  key: string;
  handoff: string;
  // done; would: shadow mode, what code would have done; told: the planner heard, since code couldn't; failed: T3 Code
  // didn't start the member, or didn't say that it had.
  result: "done" | "would" | "told" | "failed";
  action: string;
  task: string | null;
  sha: string | null;
  // How long it had waited when it was done, in minutes.
  waited: number;
  mode: Mode;
  map: string;
  why?: string;
}

export interface DispatchInput {
  map: Handoffs;
  roles: readonly string[];
  all: Task[];
  now: number;
  hold: Hold | null;
  // What the pace says may start now, in order, with the tasks whose member was just started counted as begun.
  starts: Start[];
  // By branch, for the tasks in review.
  branches: Record<string, BranchFacts>;
  // Members code started; and how many of each role are at work however they were started.
  members: MemberNow[];
  running: Record<string, number>;
  ledger: LedgerEntry[];
  // The findings the planner may approve as they are, by id; and what the team's own checks said of a proposal or a
  // finding, by task and check, from the same records the approval reads (lib/checks.ts missingChecks): the task's copy
  // is for people, and is there after another machine takes the lead, whose own records aren't.
  findings?: string[];
  words?: Record<string, Record<string, Judged>>;
  // Since when each thing code couldn't do has waited, by its key.
  waited?: Record<string, string>;
  // The same, by its key, for each it tried at its last look: until when it was held by something that isn't code's to
  // get past (this Mac's load, a subscription, the budget), if it was.
  before?: Record<string, { heldTill?: string | undefined }> | undefined;
  // Merges that landed since the planner's log last had one, by the merge's own record.
  landed?: { branch: string; sha: string; at: string }[];
  minIdeas?: number | null;
  // The new ideas nobody begins until the operator has promoted some of what waits (team.json release.maxTasks), by id.
  ideasWait?: string[];
  // For a task that names its files, the roles that may change none of them (lib/lanes.ts), by its id.
  offLane?: Record<string, string[]>;
  lastIdeas?: { started: string; ended: string } | null;
  // Whether the budget has room only for the work under way.
  budgetBound?: boolean;
  cycles?: { id: string; at: string }[];
  // How long a member may show nothing before the planner hears (team.json watchdog.stuckAfterMin).
  // The journeys whose tests pass and that still need a walk, where the team's checklist turns walks on.
  walks?: Unwalked[];
  quietMin?: number;
  // On a team with previews (.a6g/release.json): its rules for them, null once they're off, and what's up.
  previews?: PreviewFacts;
  // What went wrong in the live app and nobody has looked into yet, on a team with a responder (lib/release/faults.ts).
  faults?: { id: string; kind: string; count: number; first: string }[];
  // What each of the team's steps is now, by its name: its settings, and its script as the integration branch has it
  // (lib/steps.ts stepNow). One that was put right is a new one, tried afresh.
  steps?: Record<string, string>;
  // Who is at work on which task, however they were started: what a quiet tick needn't bring up.
  begun?: { role: string; task: string }[];
  // Members who wait on a person, or have gone quiet, however they were started: read for a team whose own hand-offs ask.
  stuck?: { event: "member.waiting" | "member.quiet"; key: string; title: string; since: string }[];
}

export interface Due {
  key: string;
  handoff: string;
  event: string;
  by: Decider;
  action: string;
  title: string;
  task: Task | null;
  branch: string | null;
  sha: string | null;
  role: string | null;
  // The rest of what the action needs: the commit a rebased branch was approved at, a council's seat, the tasks of a
  // batch, a check's name.
  rebasedFrom?: string | null;
  seat?: string;
  tasks?: string[];
  check?: string;
  brief?: string;
  since: string;
  wakeAfterMin?: number;
  wakeAfterTries?: number;
  // What a walk is made on (lib/walks.ts).
  device?: Device;
  // What the planner is told of it besides what it is.
  note?: string;
  // For a start: when anything last came of its task, and how many members have had a go at it since.
  from?: string;
  tried?: number;
  // For a preview to put up or take down: its name, and the cycle it's of.
  preview?: string;
  cycle?: string;
  // The preview that's up, for a member whose work is to look at what it shows.
  look?: Pick<Preview, "name" | "url" | "sha">;
  // The fault to look into, by its number: its words are a stranger's, and are read with a6g release fault.
  fault?: string;
}

// How often a member that ended without doing what it was started for is started again before the planner hears, where
// the map doesn't say (wakeAfterTries).
export const TRIES = 2;
// A batch of proposals waits this long for others to join it, so an approver isn't started for each one.
export const BATCH_MIN = 5;
// How long one of the team's own checks or schedules may wait before the planner hears, in minutes: as long as the packs
// give a review.
export const WAKE_MIN = 60;
const IDEAS_RETRY_MIN = 240;
// Starts that failed: this many within the hour, and code leaves it for the rest of that hour.
export const FAILS = 3;

// What a hand-off's conditions are held to: the files a branch changes, once there is one, and not what its task said.
const factsOf = (t: Task, risk?: Risk | null, files?: string[]): Facts => ({
  kind: t.kind,
  severity: t.severity,
  area: t.area,
  files: files ?? t.files,
  ui: Boolean(t.ui),
  risk: risk === undefined ? t.risk : risk,
});
const movedTo = (t: Task, status: string): string => t.history.findLast((e) => e.to === status)?.at ?? t.updatedAt;
const timesTo = (t: Task, status: string): number => t.history.filter((e) => e.to === status).length;
// When something last came of a task, or the planner or operator last touched it: a hand-in, a note, an edit. What was
// tried before that isn't held against it.
const lastProgress = (t: Task): string => t.history.findLast((e) => e.to === "review" || e.by === "planner" || e.by === "operator")?.at ?? "";
// What a task that's ready for a member is, to the map: new work, a branch to rebase, or one to change.
const readyFor = (t: Task): string => (!sentBack(t) ? "task.ready" : t.sha === null ? "merge.conflict" : "review.changes");
// Whether a member had a go at its work: one that ended because Claude couldn't be reached (lib/outages.ts) didn't.
const tried = (m: MemberNow): boolean => !m.atWork && !m.outage;
// The members started for a task that ended with nothing, since anything last came of it. A builder that gives the task
// back, or loses it, puts it in line again under a new key; however often, it's one piece of work nobody has got through.
const triesAt = (t: Task, members: MemberNow[]): number => {
  const from = lastProgress(t);
  return members.filter((m) => m.task === t.id && m.key.startsWith("start:") && tried(m) && m.at > from).length;
};
// Whether a start has had all its tries: code starts no one for it, and the planner has been asked to look.
const usedUp = (due: Pick<Due, "tried" | "wakeAfterTries">): boolean => due.tried !== undefined && due.tried >= (due.wakeAfterTries ?? TRIES);
// The same of an approved task. It takes no place in the pace's line, where nothing would come of it and the work behind
// it would wait for good; it's back in line once it's approved again, noted, changed or given back to code.
export const outOfTries = (map: Handoffs, t: Task, members: MemberNow[]): boolean =>
  t.status === "approved" &&
  startsOf(map, t).some((route) =>
    usedUp({ tried: triesAt(t, members), ...(route.handoff.wakeAfterTries ? { wakeAfterTries: route.handoff.wakeAfterTries } : {}) })
  );
const startsOf = (map: Handoffs, t: Task): Route[] =>
  routeOf(map, readyFor(t), factsOf(t)).filter(
    (route) => route.do.includes("start claimant") && codeTakes(map.mode, { by: route.by, event: route.handoff.on, task: t })
  );
// Whether code starts the member for an approved task, so nobody waits for the planner to.
export const codeStarts = (map: Handoffs, t: Task): boolean => startsOf(map, t).length > 0;
const short = (sha: string | null): string => (sha ?? "none").slice(0, 12);

// How a branch in review stands: what it still needs before it merges.
export interface Standing {
  reviewed: boolean;
  secured: boolean;
  checks: [string, Check][];
  // What refused it after it was approved, which takes judgment.
  refused: Merged | null;
  timedOut: boolean;
  // It landed, and its task is still open: something after the merge went wrong.
  landed: Merged | null;
}
export function standingOf(map: Pick<Handoffs, "checks">, t: Task, b: BranchFacts, roles: readonly string[]): Standing {
  const holds = (v: Judged | null, good: string): boolean =>
    v?.verdict === good && (v.sha === t.sha || (b.rebasedFrom !== null && v.sha === b.rebasedFrom));
  const reviewed = !b.needsReview || holds(b.review, "approve");
  // Nobody gives a pass on a team that has no security reviewer now, and the merge queue asks for none there either.
  const secured = !roles.includes("security-reviewer") || !(needsSecurity(t) || (b.review?.security && !b.security)) || holds(b.security, "pass");
  // A merge's result counts for the round it was about: one from before this hand-in, or before a later verdict on it,
  // is over.
  const judgedAt = [movedTo(t, "review"), b.review?.at ?? "", b.security?.at ?? "", ...Object.values(b.checks).map((v) => v.at)].sort().at(-1) ?? "";
  const last = b.merge && b.merge.at > judgedAt ? b.merge : null;
  // Nor does what refused it before it was given back to code (a6g task hands-on), which says to try again.
  const merge = last?.result === "merged" || (last && last.at < givenBackAt(t)) ? null : last;
  return {
    reviewed,
    secured,
    checks: checksFor(map, "merging", factsOf(t, riskOf(t, b), b.files)).filter(([id]) => !holds(b.checks[id] ?? null, "pass")),
    refused: merge && merge.result !== "timed-out" ? merge : null,
    timedOut: merge?.result === "timed-out",
    landed: last?.result === "merged" ? last : null,
  };
}
// A branch that needs no review has no reviewer's word on its risk, and no risk to speak of: it adds tests.
const riskOf = (t: Task, b: BranchFacts): Risk | null => (b.needsReview ? ((b.review?.risk as Risk | undefined) ?? t.risk) : "low");

// What code would have taken, on a task held out of its hands: the planner's, to do by hand. The team's own checks and
// the previews and faults stay code's, whoever does the rest, and so does a message or a line in the log. What a member of code's
// is still at work on isn't due: a hold stops what comes next.
function byHand(due: Due, members: MemberNow[]): Due[] {
  const t = due.task;
  const theirs = due.role !== null || due.action === "queue merge" || due.action.startsWith("run ");
  if (!t?.handsOff || !isHeld(t) || due.by !== "code" || due.event === "check" || Object.hasOwn(RELEASE_EVENTS, due.event) || !theirs) return [due];
  if (members.some((m) => m.key === due.key && m.atWork)) return [];
  return [{ ...due, by: "planner", key: heldKey(due.key, t), note: [due.note, heldWords(t)].filter(Boolean).join("; ") }];
}
// Told once for each hold: one that's set again is news again.
const heldKey = (key: string, t: Task): string => (t.handsOff ? `held:${key}:${t.handsOff.at}` : key);

// Everything due, whoever takes it, the oldest first within each task's own order.
export function owed(input: DispatchInput): Due[] {
  const { map, all, now, hold, branches, members, ledger } = input;
  const due: Due[] = [];
  const has = (role: string): boolean => input.roles.includes(role);
  type Rest = Omit<Due, "handoff" | "event" | "by" | "action" | "title" | "wakeAfterMin" | "wakeAfterTries" | "role">;
  const add = (route: Route, action: string, rest: Rest, claimant: string | null = null): void => {
    const role = startOf(action);
    due.push({
      handoff: route.id,
      event: route.handoff.on,
      by: route.by,
      action,
      title: route.handoff.title,
      role: role === "claimant" ? claimant : role,
      ...(route.handoff.wakeAfterMin ? { wakeAfterMin: route.handoff.wakeAfterMin } : {}),
      // (A merge that timed out counts its time-outs by it, below.)
      ...(route.handoff.wakeAfterTries && route.handoff.on !== "merge.timedout" ? { wakeAfterTries: route.handoff.wakeAfterTries } : {}),
      ...(route.handoff.brief ? { brief: route.handoff.brief } : {}),
      ...rest,
    });
  };
  // Every action of every hand-off the event sets off; a second one on the same event has a key of its own.
  const on = (event: string, facts: Facts, rest: Rest): void => {
    for (const route of routeOf(map, event, facts))
      for (const action of route.do) {
        const role = startOf(action);
        if (role && role !== "claimant" && !has(role)) continue;
        const main = MAIN[event] === action;
        add(route, action, main ? rest : { ...rest, key: `${rest.key}:${route.id}:${action.replaceAll(" ", "-")}` });
      }
  };
  const ended = (key: string, from: string): number => members.filter((m) => m.key === key && tried(m) && m.at > from).length;
  // What only the hand-offs a team added follow: the rest of these is done without the map (lib/handoffs.ts).
  const added = (event: string, facts: Facts, rest: Rest): void => {
    for (const route of routeOf(map, event, facts).filter((r) => map.own.includes(r.id)))
      for (const action of route.do) {
        const role = startOf(action);
        if (!role || (has(role) && !hold)) add(route, action, { ...rest, key: `${rest.key}:${route.id}:${action.replaceAll(" ", "-")}` });
      }
  };

  const cycles = input.cycles ?? [];
  const up = input.previews?.up ?? [];
  const wanted = input.previews ? previewDues(input.previews, { all, branches, cycles, members }) : [];
  for (const { event, ...rest } of wanted) on(event, rest.task ? factsOf(rest.task) : {}, rest);
  for (const f of input.faults ?? [])
    on(
      "fault.new",
      { severity: f.kind === "uptime" ? "blocker" : "major" },
      {
        key: `fault:${f.id}`,
        task: null,
        branch: null,
        sha: null,
        since: f.first,
        fault: f.id,
        note: `${f.id}, ${f.count === 1 ? "once" : `${f.count} times`} so far (a6g release fault ${f.id})`,
      }
    );
  const lookAt = (p: Preview | null | undefined): Pick<Due, "look"> => (p ? { look: { name: p.name, url: p.url, sha: p.sha } } : {});
  // Its reviewer starts once its preview is there to look at, or didn't come in time.
  const waits = (t: Task): boolean => waitsForPreview(t, wanted, { rules: input.previews?.rules ?? null, members, ledger, now });

  // A pause that lets some work finish starts nothing outside it (claimRefusal holds the claims to it already).
  const open = all.filter((t) => t.status === "review" && t.branch && t.sha);
  for (const t of open) {
    const b = branches[t.branch as string];
    if (!b || b.queued) continue;
    const at = { task: t, branch: t.branch, sha: t.sha, ...lookAt(previewOf(up, t)) };
    if (b.unread) {
      on("merge.refused", factsOf(t), { ...at, key: `unread:${t.id}:${short(t.sha)}`, since: movedTo(t, "review"), note: b.unread });
      continue;
    }
    const s = standingOf(map, t, b, input.roles);
    const since = movedTo(t, "review");
    const facts = factsOf(t, undefined, b.files);
    const judged = factsOf(t, riskOf(t, b), b.files);
    if (s.landed) {
      const note = `it merged at ${s.landed.sha}, and task ${t.id} is still open: ${s.landed.message}`;
      on("merge.refused", judged, { ...at, key: `unclosed:${t.id}:${short(t.sha)}`, since: s.landed.at, note });
      continue;
    }
    // What it still needs is asked for all the same: it may be what the merge was refused for.
    if (s.refused)
      on("merge.refused", judged, { ...at, key: `refused:${t.id}:${short(t.sha)}:${s.refused.at}`, since: s.refused.at, note: s.refused.message });
    if (!s.reviewed && !waits(t)) on("task.submitted", facts, { ...at, key: `review:${t.id}:${short(t.sha)}`, since });
    if (!s.secured) on("security.needed", facts, { ...at, key: `security:${t.id}:${short(t.sha)}`, since: b.review?.security ? b.review.at : since });
    if (!s.reviewed || !s.secured) continue;
    const passed =
      [b.review?.at, b.security?.at]
        .filter((x): x is string => Boolean(x))
        .sort()
        .at(-1) ?? since;
    for (const [id, check] of s.checks) {
      const now = input.steps?.[stepOf(check.do[0] as string) ?? ""];
      due.push({
        key: `check:${id}:${t.id}:${short(t.sha)}${now ? `:${now}` : ""}`,
        handoff: `checks.${id}`,
        event: "check",
        by: "code",
        action: check.do[0] as string,
        title: check.title,
        role: startOf(check.do[0] as string),
        check: id,
        ...(check.brief ? { brief: check.brief } : {}),
        ...at,
        since: passed,
        wakeAfterMin: WAKE_MIN,
      });
    }
    if (s.checks.length || s.refused) continue;
    const merge = { ...at, rebasedFrom: b.rebasedFrom };
    if (s.timedOut) {
      const tries = ledger.filter((e) => e.key.startsWith(`requeue:${t.id}:${short(t.sha)}:`) && e.result !== "told").length;
      const most = routeOf(map, "merge.timedout", judged)[0]?.handoff.wakeAfterTries ?? 3;
      if (tries >= most) on("merge.refused", judged, { ...at, key: `timedout:${t.id}:${short(t.sha)}`, since: b.merge?.at ?? passed });
      else on("merge.timedout", judged, { ...merge, key: `requeue:${t.id}:${short(t.sha)}:${b.merge?.at}`, since: b.merge?.at ?? passed });
    } else
      on(b.rebasedFrom ? "task.rebased" : "verdicts.passed", judged, {
        ...merge,
        key: `merge:${t.id}:${short(t.sha)}`,
        since: b.rebasedFrom ? since : passed,
      });
  }

  // Work to start, as the pace orders it. New work that would touch what a branch in review does waits for that branch,
  // so nobody builds on files about to change under them.
  // Held work, and work whose tries are used up, takes no place in the pace's line, so what's free to start of it is
  // worked out here, for the planner.
  const takers = (t: Task): string[] => input.roles.filter((r) => claimRefusal(t, r, all, hold) === null);
  const offLane = (t: Task): string[] => input.offLane?.[t.id] ?? [];
  const freed = all.flatMap((t) => {
    const free = t.status === "approved" && (isHeld(t) || outOfTries(map, t, members)) && !input.ideasWait?.includes(t.id);
    const role = free ? takers(t).find((r) => !offLane(t).includes(r)) : undefined;
    return role ? [{ id: t.id, role }] : [];
  });
  for (const start of [...input.starts.filter((s) => !freed.some((f) => f.id === s.id)), ...freed]) {
    const t = all.find((x) => x.id === start.id);
    if (!t) continue;
    if (!sentBack(t) && conflictOf(t, open)) continue;
    for (const route of routeOf(map, readyFor(t), factsOf(t)))
      for (const action of route.do)
        add(
          route,
          action,
          {
            key: `${action === "start claimant" ? "start" : `${route.id}:${action.replaceAll(" ", "-")}`}:${t.id}:${timesTo(t, "approved")}`,
            task: t,
            branch: t.branch,
            sha: t.sha,
            since: movedTo(t, "approved"),
            ...(action === "start claimant" ? { from: lastProgress(t), tried: triesAt(t, members) } : {}),
          },
          start.role
        );
  }

  // Work that names only files that nobody who takes its kind may change: whoever built it, its merge would be refused.
  for (const t of all) {
    const roles = offLane(t).length ? takers(t) : [];
    if (roles.length && roles.every((r) => offLane(t).includes(r)))
      due.push({
        key: `lane:${t.id}:${timesTo(t, "approved")}`,
        handoff: "role",
        event: "task.ready",
        by: "planner",
        action: "decide",
        title: "Give it to a role that may change its files",
        task: t,
        branch: t.branch,
        sha: t.sha,
        role: null,
        since: movedTo(t, "approved"),
        note: `it names only files outside the lane of the ${roles.join(" and the ")} (${t.files.slice(0, 3).join(", ")}), so its branch couldn't merge, and nobody is started on it: ${renameFiles(t)}`,
      });
  }

  // Meant for a role of the team's own that's gone from team.json since: nobody else may claim it, so it waits for good.
  for (const t of all)
    if (t.role && t.status === "approved" && !has(t.role))
      due.push({
        key: `role:${t.id}:${t.role}`,
        handoff: "role",
        event: "task.ready",
        by: "planner",
        action: "decide",
        title: "Give it to someone else",
        task: t,
        branch: t.branch,
        sha: t.sha,
        role: null,
        since: movedTo(t, "approved"),
        note: roleGone(t),
      });

  // Members code started that ended without doing what they were for, once they have been tried again.
  for (const m of members) {
    const most = due.find((d) => d.key === m.key)?.wakeAfterTries ?? TRIES;
    const t = all.find((x) => x.id === m.task) ?? null;
    const from = t && m.key.startsWith("start:") ? lastProgress(t) : "";
    if (!tried(m) || m.settled || ended(m.key, from) < most || members.some((x) => x.key === m.key && x.atWork)) continue;
    if (!t || !unfinished(m, t, branches, input.words)) continue;
    if (!due.some((d) => d.key === `stopped:${m.key}`))
      on("member.stopped", factsOf(t), { key: `stopped:${m.key}`, task: t, branch: t.branch, sha: m.sha, since: m.ended ?? m.at });
  }
  // One that stopped while it held its task, whatever the count: nobody else can take it until it's released.
  for (const m of members)
    if (!m.atWork && !m.settled && m.key.startsWith("start:")) {
      const t = all.find((x) => x.id === m.task);
      if (t?.status === "building" && (t.claim?.at ?? "") >= m.at && !due.some((d) => d.key === `stopped:${m.key}`))
        on("member.stopped", factsOf(t), { key: `stopped:${m.key}`, task: t, branch: t.branch, sha: m.sha, since: m.ended ?? m.at });
    }

  // One that's at work by T3 Code's word and has shown nothing for long: it holds its place, and nothing else ends it.
  for (const m of members)
    if (m.atWork && input.quietMin && (m.quiet ?? 0) >= input.quietMin) {
      const t = all.find((x) => x.id === m.task) ?? null;
      on("member.stopped", t ? factsOf(t) : {}, {
        key: `quiet:${m.thread}`,
        task: t,
        branch: t?.branch ?? null,
        sha: m.sha,
        since: m.at,
        note: `"${m.title}" (thread ${m.thread}) has shown nothing for ${m.quiet} min and still holds its place: read it (t3_thread_read), and interrupt it if it's stuck (t3_thread_interrupt); code starts another once it has ended`,
      });
    }

  // The team's own checks on a proposal, or on a finding the planner may approve, as it's written now. Whoever approves
  // it waits for them; one that found something is the planner's, whose it is to put right.
  const written = all.filter((t) => t.status === "proposed" && !["journey", "direction", "design"].includes(t.kind) && t.score);
  const findings = all.filter((t) => t.status === "triage" && input.findings?.includes(t.id));
  const unchecked = new Set<string>();
  for (const t of [...written, ...findings])
    for (const [id, check] of checksFor(map, "approved", factsOf(t))) {
      const words = wordsOf(t);
      const found = input.words?.[t.id]?.[id];
      if (found?.sha === words && found.verdict === "pass") continue;
      unchecked.add(t.id);
      const failed = found?.sha === words;
      due.push({
        key: `${failed ? "failed" : "check"}:${id}:${t.id}:${words}`,
        handoff: `checks.${id}`,
        event: "check",
        by: failed ? "planner" : "code",
        action: failed ? "decide" : (check.do[0] as string),
        title: failed ? `${check.title} found issues` : check.title,
        task: t,
        branch: null,
        sha: words,
        role: failed ? null : startOf(check.do[0] as string),
        check: id,
        ...(check.brief && !failed ? { brief: check.brief } : {}),
        ...(failed ? { note: `${found.note} (it's approved once it passes: change it, and it's checked again)` } : { wakeAfterMin: WAKE_MIN }),
        since: t.status === "triage" ? t.createdAt : movedTo(t, "proposed"),
      });
    }

  if (!hold) {
    // The approver, on every proposal that waits for it, once the newest has waited a moment for others to join it.
    // One that's held is the planner's to put to them, apart from the rest.
    const byCode = (event: string, t: Task): boolean => isHeld(t) && routeOf(map, event, {}).some((route) => route.by === "code");
    const free = written.filter((t) => !t.sentUp && !unchecked.has(t.id));
    for (const t of free.filter((t) => byCode("proposals.waiting", t)))
      on(
        "proposals.waiting",
        {},
        { key: `proposals:${t.id}@${timesTo(t, "proposed")}`, task: t, branch: null, sha: null, tasks: [t.id], since: movedTo(t, "proposed") }
      );
    const proposed = free.filter((t) => !byCode("proposals.waiting", t));
    const newest = proposed
      .map((t) => movedTo(t, "proposed"))
      .sort()
      .at(-1);
    const oldest = proposed.map((t) => movedTo(t, "proposed")).sort()[0];
    if (newest && oldest && !input.running["approver"] && now - Date.parse(newest) >= BATCH_MIN * 60_000)
      on(
        "proposals.waiting",
        {},
        {
          key: `proposals:${hash(...proposed.map((t) => `${t.id}@${timesTo(t, "proposed")}`)).slice(0, 12)}`,
          task: null,
          branch: null,
          sha: null,
          tasks: proposed.map((t) => t.id),
          since: oldest,
        }
      );
    const unread = has("business-lead")
      ? awaitingBusinessRead(all)
          .filter((t) => !isHeld(t))
          .slice(0, 8)
      : [];
    if (unread.length && !input.running["business-lead"])
      on("feature.unread", unread.length === 1 && unread[0] ? factsOf(unread[0]) : {}, {
        key: `business:${hash(...unread.map((t) => t.id)).slice(0, 12)}`,
        task: null,
        branch: null,
        sha: null,
        tasks: unread.map((t) => t.id),
        since: unread.map((t) => t.updatedAt).sort()[0] ?? new Date(now).toISOString(),
      });
    // More ideas, while the queue is under the team's minimum: never beside another pass, nor soon after one that
    // brought nothing.
    const last = input.lastIdeas ?? null;
    const dry = last && now - Date.parse(last.ended) < IDEAS_RETRY_MIN * 60_000 && !all.some((t) => t.by === "innovator" && t.createdAt >= last.started);
    const asked = all.find((t) => isApproved(t) && asksForIdeas(t) && !isHeld(t));
    // Where journeys are whole, what's begun is finished before anything new is thought of, unless someone asked.
    const low = !all.some(unfinishedWhole) && ideasQueued(all).length < (input.minIdeas ?? 0);
    if (input.minIdeas != null && !input.running["innovator"] && !input.budgetBound && !dry && (asked || low))
      on(
        "ideas.low",
        {},
        {
          key: `ideas:${asked ? asked.id : (last?.ended ?? "first")}`,
          task: asked ?? null,
          branch: null,
          sha: null,
          since: last?.ended ?? new Date(now).toISOString(),
        }
      );
  }
  for (const t of all) {
    if (t.status === "done" || t.status === "rejected") continue;
    if (t.council && !t.council.outcome && !["ready", "closed"].includes(phaseOf(t.council, now).phase)) {
      const { council } = t;
      for (const { seat } of council.seats)
        if (!council.proposals.some((p) => p.seat === seat) && !council.opinions.some((o) => o.seat === seat))
          on("council.opened", factsOf(t), { key: `seat:${t.id}:${council.id}:${seat}`, task: t, branch: null, sha: null, seat, since: council.openedAt });
    }
    if (!hold && t.stream?.state === "wanted" && isApproved(t))
      on("stream.wanted", factsOf(t), { key: `stream:${t.id}:${t.stream.at}`, task: t, branch: null, sha: null, since: t.stream.at });
    // A pause that lets a journey finish waits for its audit too.
    if ((!hold || hold.journeys.includes(t.id) || !holdRefusal(t, hold)) && journeyDue(t, all)) {
      const children = all.filter((x) => x.parent === t.id && finished(x));
      const since =
        children
          .map((x) => movedTo(x, "done"))
          .sort()
          .at(-1) ?? t.updatedAt;
      const last = cycles.at(-1);
      const shown = last && up.find((p) => p.name === cycleName(last.id) && p.state === "up");
      // A whole journey is its panel's to use, and who sits next is in its record (lib/tasks/journey.ts): the planner
      // starts them, whatever the map gives code.
      if (isWhole(t)) {
        for (const route of routeOf(map, "journey.due", factsOf(t)).slice(0, 1))
          due.push({
            key: `journey:${t.id}:${children.length}`,
            handoff: route.id,
            event: "journey.due",
            by: "planner",
            action: "decide",
            title: route.handoff.title,
            role: null,
            task: t,
            branch: null,
            sha: null,
            since,
            note: "its panel sits: a6g journey status says who is next",
          });
        continue;
      }
      on("journey.due", factsOf(t), { key: `journey:${t.id}:${children.length}`, task: t, branch: null, sha: null, since, ...lookAt(shown) });
      // Then its walks, one at a time, each once the audit and the walk before it have ended: what they file is work
      // under it, and the journey is due again only when that's done.
      const walk = input.walks?.find((w) => w.journey === t.id);
      // An audit code is about to start counts as one under way: what it files may be what the walk would find.
      const audits = due.filter((d) => d.event === "journey.due" && d.task?.id === t.id && codeTakes(map.mode, d));
      const begun = (key: string): boolean =>
        ledger.some((e) => (e.key === key || e.key === heldKey(key, t)) && ["done", "told"].includes(e.result)) || members.some((m) => m.key === key);
      if (walk && audits.every((d) => begun(d.key)) && !members.some((m) => m.atWork && m.key.startsWith(`journey:${t.id}:`))) {
        const at = {
          key: `walk:${t.id}:${walk.done}`,
          task: t,
          branch: null,
          sha: null,
          since: walk.since > since ? walk.since : since,
          note: walk.missing,
        };
        if (!walk.over) on("journey.unwalked", factsOf(t), { ...at, device: walk.device, ...lookAt(shown) });
        else
          for (const route of routeOf(map, "journey.unwalked", factsOf(t)))
            due.push({
              ...at,
              handoff: route.id,
              event: "journey.unwalked",
              by: "planner",
              action: "decide",
              title: route.handoff.title,
              role: null,
              note: `${walk.missing}; ${walk.over}`,
            });
      }
    }
  }
  for (const { branch, sha, at } of input.landed ?? []) {
    const t = all.find((x) => x.branch === branch) ?? null;
    on("merge.landed", t ? factsOf(t) : {}, { key: `landed:${branch}:${sha}`, task: t, branch, sha, since: at });
  }
  // What left its mark on a task within the day: what's older was over before the map asked for it.
  if (map.own.length) {
    const day = new Date(now - 86_400_000).toISOString();
    for (const t of all)
      for (const { event, at } of marksOf(t))
        if (at > day) added(event, factsOf(t), { key: `${event}:${t.id}:${at}`, task: t, branch: t.branch, sha: t.sha, since: at });
    for (const { event, key, title, since } of input.stuck ?? [])
      added(event, {}, { key: `${event}:${key}`, task: null, branch: null, sha: null, since, note: `"${title}"` });
  }
  // What still goes on while the team is paused does while it's pausing too.
  due.push(...scheduled(input).filter((d) => !hold || WHILE_PAUSED.includes(d.action)));
  return due.flatMap((d) => byHand(d, members));
}
// What's said of work meant for a role that's gone, wherever the planner reads of it.
export const roleGone = (t: Pick<Task, "id" | "role">): string =>
  `it's meant for the ${t.role}, a role this team no longer has, so nobody can claim it (a6g task edit ${t.id} --role none, or a role the team has)`;
// What the factory did of its own accord about a task, as the task itself has it: an answer, a claim that ran out, a wait
// that's over, a journey that was closed, and what the checks after a merge filed.
function marksOf(t: Task): { event: string; at: string }[] {
  const answer = t.proposal?.answer;
  return [
    ...(t.by === MERGE ? [{ event: t.body.includes("(a6g: verify:flaky:") ? "test.flaky" : "checks.failed", at: t.createdAt }] : []),
    ...(answer && ["accepted", "smaller"].includes(answer.verdict) ? [{ event: "direction.answered", at: answer.at }] : []),
    ...(t.kind === "direction" ? [] : t.notes.filter((n) => n.kind === "answer").map((n) => ({ event: "question.answered", at: n.at }))),
    ...t.history.flatMap(({ at, by, from, to, sha }) => {
      if (from === "building" && to === "approved" && by === WATCHDOG) return [{ event: "lease.expired", at }];
      if (from === "blocked" && to && [WATCHDOG, MERGE].includes(by) && !sha) return [{ event: "wait.over", at }];
      return t.kind === "journey" && to === "done" ? [{ event: "journey.proven", at }] : [];
    }),
  ];
}
// Whether what a member was started for is still to do, now that it has ended.
export function unfinished(
  m: Pick<MemberNow, "key" | "sha" | "at">,
  t: Task,
  branches: Record<string, BranchFacts>,
  words: DispatchInput["words"] = {}
): boolean {
  const [kind, second] = m.key.split(":");
  const b = t.branch ? branches[t.branch] : undefined;
  if (kind === "check" && ["proposed", "triage"].includes(t.status)) return wordsOf(t) === m.sha && words[t.id]?.[second ?? ""]?.sha !== m.sha;
  if (kind === "start") return t.status === "approved" ? t.history.every((e) => !(e.at > m.at && e.to === "building")) : t.status === "building";
  if (t.status !== "review" || t.sha !== m.sha || !b) return false;
  if (kind === "review") return !(b.review && b.review.sha === m.sha);
  if (kind === "security") return !(b.security && b.security.sha === m.sha);
  if (kind === "check") return b.checks[second ?? ""]?.sha !== m.sha;
  return false;
}

// --- Schedules -------------------------------------------------------------------------------------------------------

const dayOf = (now: number): string => new Date(now).toLocaleDateString("sv-SE");
const weekOf = (now: number): string => {
  const d = new Date(now);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return d.toLocaleDateString("sv-SE");
};
// The turn a schedule is in, whose name keys it: each turn is taken once, and one missed while the team was paused is
// taken once when it's back, not once for each.
export function turnOf(every: string, { now, cycles, merged }: { now: number; cycles: number; merged: number }): string | null {
  if (every === "day") return dayOf(now);
  if (every === "week") return weekOf(now);
  if (every === "cycle") return cycles ? `cycle ${cycles}` : null;
  const min = everyMinutes(every);
  if (min) return new Date(Math.floor(now / (min * 60_000)) * min * 60_000).toISOString();
  const n = Math.floor(merged / Number(every.split(" ")[0]));
  return n ? `merges ${n}` : null;
}
function scheduled({ map, all, now, cycles = [], ledger, roles, waited = {} }: DispatchInput): Due[] {
  const merged = all.filter((t) => t.status === "done" && t.sha).length;
  return Object.entries(map.schedules).flatMap(([id, s]) => {
    const turn = turnOf(s.every, { now, cycles: cycles.length, merged });
    if (!turn || ledger.some((e) => e.key.startsWith(`schedule:${id}:${turn}:`) && e.result !== "would" && s.by === "planner")) return [];
    return s.do.flatMap((action): Due[] => {
      const role = startOf(action);
      if (role && !roles.includes(role)) return [];
      const key = `schedule:${id}:${turn}:${action.replaceAll(" ", "-")}`;
      return [
        {
          key,
          handoff: `schedules.${id}`,
          event: "schedule",
          by: s.by,
          action,
          title: s.title,
          task: null,
          branch: null,
          sha: null,
          role,
          ...(s.brief ? { brief: s.brief } : {}),
          since: waited[key] ?? new Date(now).toISOString(),
          ...(s.by === "code" ? { wakeAfterMin: WAKE_MIN } : {}),
        },
      ];
    });
  });
}

// --- Who takes it ----------------------------------------------------------------------------------------------------

// Whether code takes a due in this mode. A team's own checks and schedules are code's in every mode, since no planner
// ever did them, and so is what's built in (a preview); the rest is by the map, and in half mode only for odd-numbered tasks, so the two halves of a team's
// work can be compared. What isn't about one task stays the planner's then.
export function codeTakes(mode: Mode, due: Pick<Due, "by" | "event" | "task">): boolean {
  if (due.by !== "code") return false;
  if (due.event === "check" || due.event === "schedule" || (builtIn(due.event) && Object.hasOwn(RELEASE_EVENTS, due.event))) return true;
  if (mode === "on") return true;
  return mode === "half" && due.task !== null && Number(due.task.id) % 2 === 1;
}

// Whether code does all that follows an event for a task, so nobody else has to be told of it.
export function codeFollows(map: Handoffs, event: string, task: string, facts: Facts = {}): boolean {
  const routes = routeOf(map, event, facts);
  return routes.length > 0 && routes.every((route) => codeTakes(map.mode, { by: route.by, event, task: { id: task } as Task }));
}

// What a member's end settles by itself is started again when it ended without doing it: the task, the verdict or the
// decision says so. The rest leaves no such mark, so it's done once it's started.
const AGAIN = [
  "task.ready",
  "review.changes",
  "merge.conflict",
  "task.submitted",
  "security.needed",
  "check",
  "council.opened",
  "stream.wanted",
  "proposals.waiting",
  "feature.unread",
  "journey.unwalked",
  "preview.wanted",
  "preview.over",
  "fault.new",
];
// A job of a schedule's that never said how it went: it was cut off half way (this Mac restarted), and may have left
// something behind. One that failed said so to the operator itself (lib/release/jobs.ts), and has its next turn.
const cutOff = (due: Due, mine: MemberNow[]): boolean =>
  due.event === "schedule" && JOBS.includes(due.action) && mine.length > 0 && mine.every((m) => !m.atWork && !m.ended);
const retries = (due: Due): boolean => AGAIN.includes(due.event) && (due.role !== null || due.action.startsWith("run ") || JOBS.includes(due.action));

const times = (n: number): string => (n === 1 ? "once" : `${n} times`);
const spentWords = (tried: number): string => `${tried === 1 ? "the member" : `${tried} members`} started for it ended without doing it`;
const AGAIN_ONCE = "code starts another once it has a note, a change or a new approval";
// The starts that wait for the planner, their tries used up, and why: said for as long as it's so.
export const spentStarts = (map: Pick<Handoffs, "mode">, dues: Due[]): { due: Due; why: string }[] =>
  dues.filter((due) => usedUp(due) && codeTakes(map.mode, due)).map((due) => ({ due, why: `${spentWords(due.tried ?? 0)}; ${AGAIN_ONCE}` }));
export type Next = { due: Due; what: "do" | "tell" | "would" | "wait"; why?: string };
// What to do about each due now, given what was done before: do it, tell the planner (code tried and couldn't, or it
// waited too long), leave it for a while (starting it keeps failing), or, in shadow mode, write down that code would
// have. Nothing, for one that's under way or done.
export function next(input: DispatchInput, dues: Due[]): Next[] {
  const { map, members, ledger, now } = input;
  const results = new Map<string, Set<string>>();
  for (const e of ledger) results.set(e.key, (results.get(e.key) ?? new Set()).add(e.result));
  const count = (key: string, result: LedgerEntry["result"], since = 0): number =>
    ledger.filter((e) => e.key === key && e.result === result && Date.parse(e.at) > since).length;
  return dues.flatMap((due): Next[] => {
    const was = results.get(due.key);
    const mine = members.filter((m) => m.key === due.key);
    // Late is late for want of code: what else held it doesn't count. The pace held a start until the first look it's
    // due at, however long ago its task was approved.
    const before = input.before?.[due.key];
    const heldTill = before ? Date.parse(before.heldTill ?? "") || 0 : input.before && due.tried !== undefined ? now : 0;
    const waited = (now - Math.max(Date.parse(due.since), heldTill)) / 60_000;
    if (!codeTakes(map.mode, due)) return map.mode === "shadow" && due.by === "code" && !was ? [{ due, what: "would" }] : [];
    const tell = (why: string): Next[] => (was?.has("told") ? [] : [{ due, what: "tell", why }]);
    const most = due.wakeAfterTries ?? TRIES;
    // A merge that was queued and is due again: its process is gone and left no result (a crash, a reboot).
    if (due.action === "queue merge") {
      const queued = count(due.key, "done");
      if (queued >= most) return tell(`it was queued ${times(queued)}, and ${queued === 1 ? "the" : "each"} merge ended without saying how`);
    } else {
      if (mine.some((m) => m.atWork) || (was?.has("done") && !(retries(due) && mine.length) && !cutOff(due, mine))) return [];
      const n = due.tried ?? mine.filter(tried).length;
      if (n >= most) {
        const last = mine.findLast((m) => m.said)?.said;
        if (stepOf(due.action)) return tell(`the step ${stepOf(due.action)} was run ${times(n)} and gave no verdict${last ? ` (${last})` : ""}`);
        if (JOBS.includes(due.action)) return tell(`it failed ${n} times, or was cut off`);
        const why = spentWords(n);
        if (due.from === undefined) return tell(why);
        // Told once for each time its tries are used up: that it was late, or used up before somebody touched it, is
        // other news.
        const spent = { ...due, key: `spent:${due.key}:${due.from}` };
        return results.has(spent.key) ? [] : [{ due: spent, what: "tell", why: `${why}; ${AGAIN_ONCE}` }];
      }
    }
    const fails = count(due.key, "failed", now - 60 * 60_000);
    if (fails >= FAILS) {
      const why = `starting it failed ${fails} times within the hour, so code leaves it for a while`;
      return [{ due, what: "wait", why }, ...tell(why)];
    }
    const late = due.wakeAfterMin && waited >= due.wakeAfterMin && !was?.has("told");
    return [{ due, what: "do" }, ...(late ? [{ due, what: "tell" as const, why: `it has waited ${Math.round(waited)} min` }] : [])];
  });
}

// --- What waits for the planner ---------------------------------------------------------------------------------------

// A line for everything the planner has to judge or do, as a quiet tick decides by (map ticks "quiet"): with none, and
// nothing changed, there's nothing to wake it for. What code takes isn't in it, but for a start it has run out of tries at.
export function forPlanner(
  input: DispatchInput,
  dues: Due[],
  // `whole`: where journeys are whole, what of them is the planner's (lib/tasks/ops.ts wholeContext).
  { requests = 0, overturned = 0, whole = [] }: { requests?: number; overturned?: number; whole?: string[] } = {}
): string[] {
  const { all, map } = input;
  const begun = (d: Due): boolean => (input.begun ?? []).some((b) => b.role === d.role && b.task === d.task?.id);
  // A schedule's turn is told as it falls (lib/dispatcher.ts), and a merge's result by the merge, where code logs none.
  const said = (d: Due): boolean => d.event === "schedule" || (d.event === "merge.landed" && map.mode !== "on" && map.mode !== "half");
  const lines = dues
    .filter((d) => d.by !== "operator" && d.by !== "approver" && (!codeTakes(map.mode, d) || usedUp(d)) && !begun(d) && !said(d))
    .map((d) => `${d.title}: ${d.key}`);
  if (requests) lines.push(`${requests} new requests`);
  if (overturned) lines.push(`${overturned} overturned decisions`);
  lines.push(...whole);
  // A finding that waits for one of the team's own checks can't be approved yet.
  const checking = new Set(dues.filter((d) => d.event === "check" && d.by === "code").map((d) => d.task?.id));
  for (const t of all) {
    if (t.status === "triage" && !checking.has(t.id)) lines.push(`triage #${t.id}`);
    else if (t.status === "researching") lines.push(`${t.sentUp ? "sent up" : "asked about"} #${t.id} ${timesTo(t, "researching")}`);
    else if (t.status === "proposed" && !t.score && !["journey", "direction", "design"].includes(t.kind)) lines.push(`unscored #${t.id}`);
    else if (t.status === "blocked" && !t.wait && !t.ask) lines.push(`blocked #${t.id} ${timesTo(t, "blocked")}`);
    else if (isApproved(t) && t.kind === "research") lines.push(`research #${t.id}`);
    if (t.stream?.state === "concept" && t.status !== "done" && t.status !== "rejected") lines.push(`concept #${t.id}`);
    if (t.council && !t.council.outcome && phaseOf(t.council, input.now).phase === "ready") lines.push(`council #${t.id} ${t.council.id}`);
    if (journeyDue(t, all)) lines.push(`journey #${t.id}`);
  }
  const OPEN = ["triage", "proposed", "researching", "approved", "building", "review", "blocked", "question"];
  if (!all.some((t) => OPEN.includes(t.status))) lines.push("nothing open: close the cycle, or finish");
  return [...new Set(lines)].sort();
}
