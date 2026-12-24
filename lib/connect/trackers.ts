// A team in step with the tracker its operator uses already: Jira (./jira.ts), Linear (./linear.ts) or GitHub Issues
// (./issues.ts), behind one interface. An issue with the agreed label is a request to the team, screened and made into
// tasks by the planner as any other; what comes of it goes back on the issue.
//
// In step both ways, each change once:
//   in    Which issue a request came from, its words and whether it was open are kept on the request itself, written with
//         it. An issue looked at again is compared with those, so one that only we changed (a comment, its status)
//         says nothing new. Its words are the request's title and body: data, wherever an agent reads them.
//   out   What the issue was last told is kept there too, and each comment ends in a line of its own that's looked for
//         before it's written, so a run cut short between the two says nothing twice.
// Words that change once a request was decided never slip into what was screened: they come in as a request of their own.
//
// Whoever may write there could keep the team busy with it all day, so only so many requests a day are made of one
// issue, and of one tracker. What's over that waits here as it last read, and comes in once there's room.
import { join } from "node:path";
import { readAppLink } from "../app.ts";
import { loadTeam } from "../config.ts";
import { type FeatureRequest, nowIso, type RequestIssue, type Task, withEvent } from "../tasks/model.ts";
import { addRequest, stakeholderFor } from "../tasks/requests.ts";
import { update } from "../tasks/store.ts";
import { hash, readJson, writeJson } from "../util.ts";
import { type Apart, apart, type Failures } from "./apart.ts";
import { workOf } from "./connections.ts";
import { hostOf } from "./hosts.ts";
import { REQUEST_LIMITS } from "./intake.ts";
import { unlinked } from "./land.ts";
import { CallProblem } from "./problem.ts";
import type { Run } from "./run.ts";

export interface Issue {
  // Its id there, which stays the same; and what people call it (SHOP-12, #14).
  id: string;
  key: string;
  url: string;
  title: string;
  body: string;
  open: boolean;
}
export type Move = "started" | "done" | "declined";
export interface Tracker {
  title: string;
  // What it reaches, in words; throws with what's wrong.
  reach(): Promise<string>;
  // The labelled issues changed since then (ms); null: every open one.
  changed(since: number | null): Promise<Issue[]>;
  // Moves an issue on, where it isn't there already and the tracker has somewhere to move it. Whether it did, or was.
  move(issue: Pick<RequestIssue, "id" | "key">, to: Move): Promise<boolean>;
  // Adds a comment, unless one of its comments has `mark` in it already.
  comment(issue: Pick<RequestIssue, "id" | "key">, text: string, mark: string): Promise<void>;
}
export class TrackerProblem extends CallProblem {}

// Another machine's clock, and a search that lags behind a change: each look goes over the last few minutes again.
const OVERLAP_MS = 10 * 60_000;
const cut = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max - 1)}…` : text);
const wordsOf = (issue: Issue): string => hash(`${issue.title}\0${issue.body}`);
const live = (r: FeatureRequest): boolean => r.status === "new" || r.status === "researching";

// Where a request stands, for its issue. Done once all its tasks are, and one of them was built.
export function stageOf(request: FeatureRequest, tasks: Map<string, Task>): NonNullable<RequestIssue["told"]> {
  if (request.status === "rejected") return "declined";
  if (request.status !== "promoted") return "taken";
  const statuses = request.tasks.flatMap((id) => tasks.get(id)?.status ?? []);
  if (statuses.includes("done") && statuses.every((s) => s === "done" || s === "rejected")) return "done";
  // Its parts: a journey, a design or an epic starts when the first of the tasks under it does.
  const under = new Set(request.tasks);
  for (let size = -1; size !== under.size;) {
    size = under.size;
    for (const t of tasks.values()) if (t.parent && under.has(t.parent)) under.add(t.id);
  }
  return [...under].some((id) => ["building", "review", "done"].includes(tasks.get(id)?.status ?? "")) ? "started" : "taken";
}
const RANK = { taken: 0, started: 1, done: 2, declined: 2 } as const;

export const A_DAY = { issue: 4, tracker: 50 } as const;

interface State {
  since: number | null;
  // Issues that changed and aren't taken in yet, by id: over the day's requests, or it didn't work.
  held?: Record<string, { issue: Issue; said?: true }>;
  // The tracker's day is used up, and that was said.
  full?: boolean;
  failed?: Failures;
}

export async function runTracker(run: Run, kind: RequestIssue["tracker"], tracker: Tracker): Promise<void> {
  const file = join(workOf(run.team, kind), "state.json");
  const state = readJson<State>(file, { since: null });
  const held = (state.held ??= {});
  const failed = (state.failed ??= {});
  const keep = (): void => writeJson(file, state);
  const things = apart(failed, run.now, { say: (text) => run.log(`${kind}: ${text}`), keep });
  const since = state.since === null ? null : state.since - OVERLAP_MS;
  const changed = new Map((await tracker.changed(since)).map((issue) => [issue.id, issue]));
  // One that's back can be told again.
  for (const id of changed.keys()) delete failed[`tell ${id}`];
  for (const [id, { issue }] of Object.entries(held)) if (!changed.has(id)) changed.set(id, issue);
  let full = false;
  for (const issue of changed.values()) {
    const [id, found] = [`in ${issue.id}`, { full: null as Full }];
    await things.each(id, `taking in ${issue.key}`, async () => {
      found.full = await takeIn(run, kind, tracker.title, issue);
    });
    const failing = failed[id] && !failed[id].aside;
    if (!found.full && !failing) {
      delete held[issue.id];
      continue;
    }
    const said = held[issue.id]?.said || found.full === "issue";
    if (said && !held[issue.id]?.said)
      run.log(`${kind}: ${issue.key} made ${A_DAY.issue} requests within a day: what it says now comes in once that's past`);
    held[issue.id] = { issue, ...(said ? { said } : {}) };
    full ||= found.full === "tracker";
  }
  if (full && !state.full) run.log(`${kind}: ${A_DAY.tracker} requests came from ${tracker.title} within a day: the rest waits until there's room again`);
  state.full = full;
  state.since = run.now;
  keep();
  await tellBack(run, kind, tracker, things);
  things.end();
}

// Whether a request may be made of an issue now, by those of the last day: null, or which of the two is used up.
type Full = "issue" | "tracker" | null;
async function roomFor(run: Run, kind: RequestIssue["tracker"], id: string): Promise<Full> {
  const from = new Date(run.now - 86_400_000).toISOString();
  const recent = (await run.requests()).filter((r) => r.issue?.tracker === kind && r.createdAt > from);
  if (recent.filter((r) => r.issue?.id === id).length >= A_DAY.issue) return "issue";
  return recent.length >= A_DAY.tracker ? "tracker" : null;
}

// The requests an issue made, oldest first.
const madeOf = (requests: FeatureRequest[], kind: string, id: string): FeatureRequest[] =>
  requests.filter((r) => r.issue?.tracker === kind && r.issue.id === id).sort((a, b) => Number(a.id.slice(1)) - Number(b.id.slice(1)));

// Before what an issue says now, in a request made of its change.
const SAYS = "It now says:\n\n";

// Takes one in, or says which of the day's two is used up, and changes nothing.
async function takeIn(run: Run, kind: RequestIssue["tracker"], title: string, issue: Issue): Promise<Full> {
  const mine = madeOf(await run.requests(), kind, issue.id);
  const last = mine.at(-1);
  const seen = wordsOf(issue);
  const was = last?.issue;
  // Nothing of ours, and closed already: nothing to do.
  if (!last || !was) return issue.open ? await add(undefined) : null;
  if (was.seen === seen && was.open === issue.open) return null;
  const tasks = new Map((await run.tasks()).map((t) => [t.id, t]));
  const underWay = mine.filter((r) => r.status === "promoted" && stageOf(r, tasks) !== "done");
  const names = underWay.flatMap((r) => r.tasks.map((t) => `#${t}`)).join(" ");

  if (was.open && !issue.open) {
    // Asked first: where there's no room for that today, nothing is noted either, and it's the same change next time.
    const full = underWay.length
      ? await add("closed", `${issue.key} was closed on ${title} while the work on it is under way (tasks ${names}). Decide whether that goes on.`)
      : null;
    if (full) return full;
    return live(last) ? await decide(last, `closed on ${title}`) : await see(last);
  }
  if (!was.open && issue.open) {
    if (live(last) && was.about === "closed") return await decide(last, `opened again on ${title}`);
    if (!underWay.length && !live(last))
      return await add("reopened", `${issue.key} was opened again on ${title} after request ${last.id} was decided. ${SAYS}${issue.body}`);
  }
  if (was.seen === seen || !issue.open) return await see(last);
  if (!live(last))
    return await add(
      "changed",
      `${issue.key} was changed on ${title} after ${names ? `it became tasks ${names}` : `request ${mine[0]?.id} was decided`}. ${SAYS}${issue.body}`
    );
  // Not decided yet: the request says what the issue says now, and what was screened of the old words no longer holds.
  await update(run.store.requests, last.id, (r) =>
    live(r) && r.issue
      ? withEvent(
          {
            ...r,
            title: titled(r.issue.about),
            body: cut(`${r.issue.about ? r.body.slice(0, r.body.indexOf(SAYS) + SAYS.length) : ""}${issue.body}`, REQUEST_LIMITS.body),
            status: "new",
            screen: null,
            issue: { ...r.issue, seen, open: issue.open },
          },
          r.from ?? kind,
          `${r.status} → new: its words changed on ${title}`,
          { from: r.status, to: "new" }
        )
      : r
  );
  run.fresh();
  return null;

  function titled(about: RequestIssue["about"]): string {
    return cut(about ? `${issue.key} ${about === "reopened" ? "opened again" : about}: ${issue.title}` : issue.title, REQUEST_LIMITS.title);
  }
  async function add(about: RequestIssue["about"], body = issue.body): Promise<Full> {
    const full = await roomFor(run, kind, issue.id);
    if (full) return full;
    const from = await stakeholderFor(run.store, run.team, { name: title, email: `${kind}@connections.invalid`, role: `someone on ${title}` });
    const made = await addRequest(run.store, run.team, {
      title: titled(about),
      body: cut(body, REQUEST_LIMITS.body),
      from: from.id,
      by: from.id,
      issue: { tracker: kind, id: issue.id, key: issue.key, url: issue.url, seen, open: issue.open, told: null, ...(about ? { about } : {}) },
    });
    run.log(`${kind}: ${issue.key} is request ${made.id}${about ? ` (${about})` : ""}`);
    run.fresh();
    return null;
  }
  // Theirs to withdraw: nothing goes back for it.
  async function decide(request: FeatureRequest, why: string): Promise<null> {
    await update(run.store.requests, request.id, (r) => {
      if (!live(r) || !r.issue) return r;
      const by = r.from ?? kind;
      return withEvent(
        {
          ...r,
          status: "rejected",
          notes: [...r.notes, { at: nowIso(), by, text: `rejected: ${why}` }],
          issue: { ...r.issue, seen, open: issue.open, told: "declined" },
        },
        by,
        `${r.status} → rejected: ${why}`,
        { from: r.status, to: "rejected" }
      );
    });
    run.fresh();
    return null;
  }
  async function see(request: FeatureRequest): Promise<null> {
    await update(run.store.requests, request.id, (r) => (r.issue ? { ...r, issue: { ...r.issue, seen, open: issue.open } } : r));
    run.fresh();
    return null;
  }
}

async function tellBack(run: Run, kind: RequestIssue["tracker"], tracker: Tracker, things: Apart): Promise<void> {
  const tasks = new Map((await run.tasks()).map((t) => [t.id, t]));
  const site = readAppLink()?.url;
  let link: ((sha: string) => string) | null | undefined;
  for (const request of await run.requests()) {
    const issue = request.issue;
    if (issue?.tracker !== kind) continue;
    const stage = stageOf(request, tasks);
    if (issue.told !== null && RANK[stage] <= RANK[issue.told]) continue;
    // By the issue: one that's gone is gone for each of its requests.
    await things.each(`tell ${issue.id}`, `saying on ${issue.key} what came of it`, () => tell(request, issue, stage));
  }

  async function tell(request: FeatureRequest, issue: RequestIssue, stage: NonNullable<RequestIssue["told"]>): Promise<void> {
    // That they closed it while the team was at work is between the team and its operator.
    const quiet = issue.about === "closed";
    const mark = `Anything Factory, ${run.team} ${request.id}: ${stage}`;
    const say = async (...lines: string[]): Promise<void> =>
      quiet ? undefined : await tracker.comment(issue, unlinked([...lines, `— ${mark}`].join("\n\n")), mark);
    const page = site ? [`${site}/t/${run.team}/requests/${request.id}`] : [];
    const open = madeOf(await run.requests(), kind, issue.id).at(-1)?.issue?.open ?? issue.open;
    let closed = false;
    if (stage === "taken") await say(`${run.title} has this as request ${request.id}.`, ...page);
    else if (stage === "started") {
      if (open && !(await tracker.move(issue, "started"))) await say("The team has started on this.", ...page);
    } else {
      if (stage === "done") {
        link ??= await commitLinks(run);
        const landed = request.tasks.flatMap((id) => tasks.get(id)?.sha ?? []).map((sha) => (link ? link(sha) : sha.slice(0, 9)));
        await say(`This is done${landed.length ? `, and landed: ${landed.join(" ")}` : ""}.`, ...page);
      } else {
        const why = request.notes.findLast((n) => n.text.startsWith("rejected: "))?.text.slice("rejected: ".length);
        await say(`The team won't do this${why ? `: ${cut(why, 1000)}` : "."}`, ...page);
      }
      // Closed once everything it asked for is decided.
      const all = madeOf(await run.requests(), kind, issue.id).map((r) => stageOf(r, tasks));
      if (open && all.every((one) => one === "done" || one === "declined")) closed = await tracker.move(issue, all.includes("done") ? "done" : "declined");
    }
    const last = madeOf(await run.requests(), kind, issue.id).at(-1);
    if (closed && last && last.id !== request.id)
      await update(run.store.requests, last.id, (r) => (r.issue ? { ...r, issue: { ...r.issue, open: false } } : r));
    await update(run.store.requests, request.id, (r) =>
      r.issue ? { ...r, issue: { ...r.issue, told: stage, open: closed && last?.id === request.id ? false : r.issue.open } } : r
    );
    run.fresh();
  }
}

// Where a person reads what landed: on the host the team merges through; null where nothing leaves this machine.
async function commitLinks(run: Run): Promise<((sha: string) => string) | null> {
  try {
    const team = loadTeam(run.home, { strict: false });
    return team.merge.through === "local" ? null : (await hostOf(run.home, team)).link;
  } catch {
    return null;
  }
}
