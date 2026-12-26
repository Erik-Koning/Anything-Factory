// What a team's map makes due, and who takes it (lib/dispatch.ts): pure, so every rule is a case.
import "./helpers.ts";
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  type BranchFacts,
  type DispatchInput,
  type Due,
  forPlanner,
  type Judged,
  type LedgerEntry,
  next,
  outOfTries,
  owed,
  turnOf,
  WAKE_MIN,
} from "../lib/dispatch.ts";
import { resolveHandoffs, wordsOf } from "../lib/handoffs.ts";
import { briefFor } from "../lib/briefs.ts";
import { type MemberNow, taskIn } from "../lib/members.ts";
import { wentOf, wentWords } from "../lib/shadow.ts";
import { newTask, type Task } from "../lib/tasks/model.ts";
import { summary } from "../lib/tasks/ops.ts";

const NOW = Date.parse("2026-12-22T12:00:00Z");
const ago = (min: number): string => new Date(NOW - min * 60_000).toISOString();
const SHA = "a".repeat(40);
const OLD = "b".repeat(40);
const roles = ["planner", "builder", "tester", "reviewer", "security-reviewer", "approver", "innovator", "business-lead", "ux-specialist", "councillor"];
const map = (raw: Record<string, unknown> = {}) => {
  const found = resolveHandoffs({ extends: "flow", mode: "on", ...raw }, null);
  assert.deepEqual(found.problems, []);
  return found.map;
};
let n = 0;
const task = (fields: Partial<Task> = {}): Task => {
  const id = fields.id ?? String(++n + 100);
  return {
    ...(newTask({ team: "t", title: `Task ${id}`, kind: "feature", status: "approved", by: "planner" }) as Task),
    version: 1,
    createdAt: ago(600),
    updatedAt: ago(60),
    history: [{ at: ago(60), by: "planner", what: "", from: "proposed", to: "approved" }],
    ...fields,
    id,
  };
};
const inReview = (fields: Partial<Task> = {}, min = 10): Task => {
  const id = fields.id ?? String(++n + 100);
  return task({
    status: "review",
    branch: `a6g/b${id}-x`,
    sha: SHA,
    history: [
      { at: ago(120), by: "approver", what: "", from: "proposed", to: "approved" },
      { at: ago(min), by: "builder", what: "", from: "building", to: "review", sha: SHA },
    ],
    ...fields,
    id,
  });
};
const branch = (facts: Partial<BranchFacts> = {}): BranchFacts => ({
  review: null,
  security: null,
  checks: {},
  merge: null,
  queued: false,
  needsReview: true,
  rebasedFrom: null,
  ...facts,
});
const approved = (sha = SHA, risk = "low", min = 5) => ({ verdict: "approve", sha, risk, at: ago(min) });
const input = (over: Partial<DispatchInput> = {}): DispatchInput => ({
  map: map(),
  roles,
  all: [],
  now: NOW,
  hold: null,
  starts: [],
  branches: {},
  members: [],
  running: {},
  ledger: [],
  ...over,
});
const keys = (dues: Due[]): string[] => dues.map((d) => `${d.by} ${d.key.replaceAll(SHA.slice(0, 12), "sha").replaceAll(OLD.slice(0, 12), "old")}`);
const reviewOf = (t: Task, facts: Partial<BranchFacts> = {}, over: Partial<DispatchInput> = {}) =>
  input({ all: [t], branches: { [t.branch as string]: branch(facts) }, ...over });
const member = (key: string, over: Partial<MemberNow> = {}): MemberNow => ({
  thread: `t-${key}`,
  role: "reviewer",
  instance: "",
  title: "",
  key,
  task: key.split(":")[1] ?? null,
  sha: SHA,
  at: ago(9),
  atWork: true,
  ...over,
});
const entry = (key: string, result: LedgerEntry["result"] = "done"): LedgerEntry => ({
  at: ago(1),
  key,
  handoff: "",
  result,
  action: "",
  task: null,
  sha: null,
  waited: 0,
  mode: "on",
  map: "",
});

describe("a branch handed in", () => {
  test("is reviewed, then merged once every approval holds on its commit", () => {
    const t = inReview({ id: "1" });
    assert.deepEqual(keys(owed(reviewOf(t))), ["code review:1:sha"]);
    assert.deepEqual(keys(owed(reviewOf(t, { review: approved(OLD) }))), ["code review:1:sha"], "an approval of another commit isn't one");
    assert.deepEqual(keys(owed(reviewOf(t, { review: approved() }))), ["code merge:1:sha"]);
    assert.deepEqual(keys(owed(reviewOf(t, { review: approved(SHA, "high") }))), ["planner merge:1:sha"], "a risky one is the planner's");
    assert.deepEqual(keys(owed(reviewOf(t, { review: approved(), queued: true }))), [], "in the queue already");
  });

  test("goes to the security reviewer too, at once, and merges on both", () => {
    const t = inReview({ id: "1", security: { files: ["lib/auth.ts"] } });
    assert.deepEqual(keys(owed(reviewOf(t))), ["code review:1:sha", "code security:1:sha"]);
    assert.deepEqual(keys(owed(reviewOf(t, { review: approved() }))), ["code security:1:sha"]);
    const passed = { ...t, security: { files: ["lib/auth.ts"], seen: true, passed: SHA } };
    const both = { review: approved(), security: { verdict: "pass", sha: SHA, at: ago(1) } };
    assert.deepEqual(keys(owed(reviewOf(passed, both))), ["code merge:1:sha"]);
    // Sent on by its reviewer, with no security path in it.
    assert.deepEqual(keys(owed(reviewOf(inReview({ id: "2" }), { review: { ...approved(), security: true } }))), ["code security:2:sha"]);
  });

  test("that only adds tests merges without a review, whatever its risk isn't said to be", () => {
    assert.deepEqual(keys(owed(reviewOf(inReview({ id: "1" }), { needsReview: false }))), ["code merge:1:sha"]);
  });

  test("rebased with its change untouched merges on the approval it had", () => {
    const [due] = owed(reviewOf(inReview({ id: "1" }), { review: approved(OLD), rebasedFrom: OLD }));
    assert.equal(due?.event, "task.rebased");
    assert.equal(due?.rebasedFrom, OLD);
  });

  test("refused by the merge queue is the planner's, and isn't queued again until something changes", () => {
    const refused = { result: "refused", message: "", sha: "", at: ago(2) };
    const t = inReview({ id: "1" });
    assert.deepEqual(
      owed(reviewOf(t, { review: approved(), merge: refused })).map((d) => `${d.by} ${d.event}`),
      ["planner merge.refused"]
    );
    const later = { ...approved(), at: ago(1) };
    assert.deepEqual(keys(owed(reviewOf(t, { review: later, merge: refused }))), ["code merge:1:sha"], "approved again since");
  });

  test("timed out behind other merges is queued again, three times, then raised", () => {
    const t = inReview({ id: "1" });
    const merge = { result: "timed-out", message: "", sha: "", at: ago(2) };
    const due = owed(reviewOf(t, { review: approved(), merge }));
    assert.deepEqual(
      due.map((d) => `${d.by} ${d.event}`),
      ["code merge.timedout"]
    );
    const tried = [1, 2, 3].map((i) => entry(`requeue:1:${SHA.slice(0, 12)}:${i}`));
    assert.deepEqual(
      owed(reviewOf(t, { review: approved(), merge }, { ledger: tried })).map((d) => `${d.by} ${d.event}`),
      ["planner merge.refused"]
    );
  });

  test("one git can't read is the planner's", () => {
    assert.deepEqual(
      owed(reviewOf(inReview(), { unread: "gone" })).map((d) => d.by),
      ["planner"]
    );
  });

  test("on a team that has no security reviewer any more merges on its review, as the merge queue has it", () => {
    const t = inReview({ id: "1", security: { files: ["lib/auth.ts"] } });
    const without = { roles: roles.filter((r) => r !== "security-reviewer") };
    assert.deepEqual(keys(owed(reviewOf(t, { review: approved() }, without))), ["code merge:1:sha"]);
    assert.deepEqual(keys(owed(reviewOf(t, { review: approved() }))), ["code security:1:sha"]);
  });
});

describe("a task held out of code's hands", () => {
  const handsOff = { reason: "finance looks first.", by: "operator", at: ago(1) };
  const held = (key: string): string => `planner held:${key}:${handsOff.at}`;
  test("in review is the planner's to see through by hand, and is told why and how it's given back", () => {
    const t = inReview({ id: "1", handsOff });
    const [due, ...rest] = owed(reviewOf(t));
    assert.deepEqual(rest, []);
    assert.deepEqual(keys([due as Due]), [held("review:1:sha")]);
    assert.equal(due?.note, "held out of code's hands by the operator: finance looks first (a6g task hands-on 1 gives it back)");
    assert.deepEqual(next(reviewOf(t), owed(reviewOf(t))), [], "code does nothing about it");
    assert.deepEqual(keys(owed(reviewOf(t, { review: approved() }))), [held("merge:1:sha")]);
    const merge = { result: "timed-out", message: "", sha: "", at: ago(2) };
    assert.deepEqual(keys(owed(reviewOf(t, { review: approved(), merge }))), [held(`requeue:1:sha:${merge.at}`)]);
    assert.deepEqual(owed(reviewOf(t, {}, { members: [member(`review:1:${SHA.slice(0, 12)}`)] })), [], "code's reviewer finishes what it began");
    assert.deepEqual(forPlanner(reviewOf(t), owed(reviewOf(t))).length, 1, "so a quiet tick wakes the planner for it");
  });

  test("still has the team's own checks run on it, since those are code's whoever does the rest", () => {
    const own = map({
      checks: { licences: { title: "Licences", before: "merging", do: ["run licences"] } },
      steps: { licences: { run: "x", gives: "check" } },
    });
    assert.deepEqual(keys(owed(reviewOf(inReview({ id: "1", handsOff }), { review: approved() }, { map: own }))), ["code check:licences:1:sha"]);
  });

  test("approved is the planner's to start, once it's free, and nothing is due of one that waits", () => {
    const t = task({ id: "1", handsOff });
    assert.deepEqual(keys(owed(input({ all: [t] }))), [held("start:1:1")]);
    assert.deepEqual(owed(input({ all: [{ ...t, after: ["2"] }, task({ id: "2", status: "building" })] })), []);
    assert.deepEqual(owed(input({ all: [{ ...t, status: "done" }] })), [], "a hold ends with its task");
  });

  test("proposed is the planner's to put to the approver, apart from the batch code starts one on", () => {
    const at = (id: string, over: Partial<Task> = {}) =>
      task({
        id,
        kind: "bug",
        status: "proposed",
        score: { pain: 1 } as unknown as Task["score"],
        history: [{ at: ago(30), by: "planner", what: "", from: "triage", to: "proposed" }],
        ...over,
      });
    const dues = owed(input({ all: [at("1", { handsOff }), at("2")] }));
    assert.deepEqual(
      dues.map((d) => [d.by, d.tasks]),
      [
        ["planner", ["1"]],
        ["code", ["2"]],
      ]
    );
  });

  test("given back is code's again, and what refused its merge before that says nothing of now", () => {
    const merge = { result: "refused", message: "", sha: "", at: ago(3) };
    const back = (at: number) => {
      const t = inReview({ id: "1", handsOff: null });
      return { ...t, history: [...t.history, { at: ago(at), by: "operator", what: "gave it back to code" }] };
    };
    assert.deepEqual(keys(owed(reviewOf(back(1), { review: approved(), merge }))), ["code merge:1:sha"]);
    assert.equal(owed(reviewOf(back(4), { review: approved(), merge }))[0]?.event, "merge.refused");
  });
});

describe("the team's own checks", () => {
  const checks = { licences: { title: "Licences", before: "merging", do: ["run licences"], when: { risk: ["high"] } } };
  const steps = { licences: { run: "x", gives: "check" } };
  test("run once the reviewers have approved, and hold the merge until they pass the same commit", () => {
    const own = { map: map({ checks, steps, handoffs: { merge: { unless: null } } }) };
    const t = inReview({ id: "1" });
    assert.deepEqual(keys(owed(reviewOf(t, {}, own))), ["code review:1:sha"]);
    assert.deepEqual(keys(owed(reviewOf(t, { review: approved(SHA, "high") }, own))), ["code check:licences:1:sha"]);
    assert.deepEqual(keys(owed(reviewOf(t, { review: approved(SHA, "low") }, own))), ["code merge:1:sha"], "not for this one");
    const passed = { review: approved(SHA, "high"), checks: { licences: { verdict: "pass", sha: SHA, at: ago(1) } } };
    assert.deepEqual(keys(owed(reviewOf(t, passed, own))), ["code merge:1:sha"]);
    const stale = { review: approved(SHA, "high"), checks: { licences: { verdict: "pass", sha: OLD, at: ago(1) } } };
    assert.deepEqual(keys(owed(reviewOf(t, stale, own))), ["code check:licences:1:sha"]);
  });
  test("go by the files the branch changes, and not what its task said it would", () => {
    const own = map({
      checks: { packages: { title: "Packages", before: "merging", do: ["run licences"], when: { path: ["package.json"] } } },
      steps,
      handoffs: { merge: { unless: { path: ["packages/payments/"] } } },
    });
    const t = inReview({ id: "1", files: ["src/checkout/"] });
    const at = (files: string[]) => keys(owed(reviewOf(t, { review: approved(), files }, { map: own })));
    assert.deepEqual(at(["src/checkout/a.ts"]), ["code merge:1:sha"]);
    assert.deepEqual(at(["packages/payments/charge.ts"]), ["planner merge:1:sha"]);
    assert.deepEqual(at(["package.json"]), ["code check:packages:1:sha"]);
  });
  test("are asked for though the last merge was refused: it may have been for want of one", () => {
    const own = { map: map({ checks: { licences: { ...checks.licences, when: undefined } }, steps }) };
    const merge = { result: "refused", message: "not checked", sha: "", at: ago(2) };
    const t = inReview({ id: "1" });
    assert.deepEqual(
      owed(reviewOf(t, { review: approved(), merge }, own)).map((d) => `${d.by} ${d.event}`),
      ["planner merge.refused", "code check"]
    );
    const passed = { review: approved(), merge, checks: { licences: { verdict: "pass", sha: SHA, at: ago(1) } } };
    assert.deepEqual(keys(owed(reviewOf(t, passed, own))), ["code merge:1:sha"], "and it's queued again once it passed");
  });
  test("that code can't get done are the planner's to hear of after an hour, as a review is", () => {
    const own = { map: map({ checks: { licences: { ...checks.licences, when: undefined } }, steps }) };
    assert.equal(own.map.handoffs["review"]?.wakeAfterMin, WAKE_MIN, "the same as the packs give a review");
    const at = (min: number) => {
      const it = reviewOf(inReview({ id: "1" }, min + 5), { review: approved(SHA, "low", min) }, own);
      return next(it, owed(it)).map((x) => x.what);
    };
    assert.deepEqual(at(59), ["do"]);
    assert.deepEqual(at(61), ["do", "tell"]);
  });
  test("before a finding is approved by the planner, who isn't woken for it until they pass", () => {
    const own = map({ checks: { legal: { title: "Legal", before: "approved", do: ["ask operator"] } } });
    const t = task({ id: "1", kind: "bug", severity: "major", by: "tester", status: "triage", history: [] });
    const it = (verdict?: string) =>
      input({ map: own, all: [t], findings: ["1"], words: verdict ? { "1": { legal: { verdict, sha: wordsOf(t), note: "no", at: ago(1) } } } : {} });
    assert.deepEqual(keys(owed(it())), [`code check:legal:1:${wordsOf(t)}`]);
    assert.deepEqual(forPlanner(it(), owed(it())), []);
    assert.deepEqual(owed(it("pass")), []);
    assert.deepEqual(forPlanner(it("pass"), []), ["triage #1"]);
    assert.deepEqual(
      owed(it("issues")).map((d) => d.by),
      ["planner"]
    );
    assert.deepEqual(owed({ ...it(), findings: [] }), [], "one the planner has to propose first is checked then");
  });
  test("before a proposal is approved: asked for as it's written, and the approver waits for them", () => {
    const own = map({ checks: { legal: { title: "Legal", before: "approved", do: ["ask operator"] } } });
    const history = [{ at: ago(30), by: "planner", what: "", from: "triage", to: "proposed" }];
    const t = task({ id: "1", kind: "bug", status: "proposed", score: { pain: 1 } as unknown as Task["score"], history });
    const at = (words: Record<string, Judged> = {}, x = t) => owed(input({ map: own, all: [x], words: { "1": words } }));
    assert.deepEqual(keys(at()), [`code check:legal:1:${wordsOf(t)}`]);
    const [first] = next(input({ map: own, all: [t] }), at());
    assert.equal(first?.what, "do");
    const given = (verdict: "pass" | "issues", sha: string) => ({ legal: { verdict, sha, note: "we can't promise that", at: ago(1) } });
    // The task's copy is for people: after another machine takes the lead it's there, and the record the approval reads isn't.
    const told = { ...t, checks: { legal: { verdict: "pass" as const, of: wordsOf(t), note: "", by: "operator", at: ago(1) } } };
    assert.deepEqual(keys(at({}, told)), [`code check:legal:1:${wordsOf(t)}`]);
    assert.deepEqual(
      at(given("pass", wordsOf(t))).map((d) => d.event),
      ["proposals.waiting"]
    );
    assert.deepEqual(keys(at(given("pass", "older words"))), [`code check:legal:1:${wordsOf(t)}`], "written differently since");
    const [failed, ...rest] = at(given("issues", wordsOf(t)));
    assert.deepEqual([failed?.by, rest.length], ["planner", 0]);
    assert.match(failed?.note ?? "", /we can't promise that/);
  });
  test("are code's to start even where the map is off", () => {
    const own = map({ mode: "off", extends: "classic", checks, steps });
    const t = inReview();
    const it = reviewOf(t, { review: approved(SHA, "high") }, { map: own });
    assert.deepEqual(
      next(it, owed(it)).map((x) => `${x.what} ${x.due.event}`),
      ["do check"]
    );
  });
});

describe("work a hand-off's `when` leaves out", () => {
  test("is the planner's", () => {
    const t = inReview({ id: "1" });
    const at = (handoffs: Record<string, unknown>, risk: string) =>
      keys(owed(reviewOf(t, { review: approved(SHA, risk) }, { map: map({ handoffs }) }))).map((k) => k.split(":")[0]);
    const low = { when: { risk: ["low"] }, unless: null };
    assert.deepEqual(at({ merge: low }, "low"), ["code merge"]);
    assert.deepEqual(at({ merge: low }, "medium"), ["planner merge"]);
    const beside = { title: "Say so", from: "review", to: "merging", on: "verdicts.passed", by: "code", do: ["notify"] };
    assert.deepEqual(at({ merge: low, say: beside }, "medium"), ["code merge", "planner merge"], "telling you isn't merging");
  });
});

describe("work to start", () => {
  const start = (t: Task, role = "builder") => ({ id: t.id, role, size: "M" as const, cost: 1 });
  test("each start goes to its own task's role, whatever else the hand-off does", () => {
    const [bug, tests] = [task({ id: "1", kind: "bug" }), task({ id: "2", kind: "test" })];
    const own = map({ handoffs: { start: { do: ["start claimant", "tell planner"] } } });
    const due = owed(input({ map: own, all: [bug, tests], starts: [start(bug), start(tests, "tester")] }));
    assert.deepEqual(
      due.map((d) => `${d.task?.id} ${d.action} ${d.role}`),
      ["1 start claimant builder", "1 tell planner null", "2 start claimant tester", "2 tell planner null"]
    );
  });
  test("follows the pace, and says whether it's new, sent back or to be rebased", () => {
    const fresh = task({ id: "1" });
    const back = task({ id: "2", branch: "a6g/b2-x", sha: SHA, rounds: 1 });
    const conflict = task({ id: "3", branch: "a6g/b3-x", sha: null });
    const due = owed(input({ all: [fresh, back, conflict], starts: [start(fresh), start(back), start(conflict)] }));
    assert.deepEqual(
      due.map((d) => `${d.key} ${d.event} ${d.role}`),
      ["start:1:1 task.ready builder", "start:2:1 review.changes builder", "start:3:1 merge.conflict builder"]
    );
  });
  test("meant for a role the team has no more is the planner's to give to someone else, and it's told which", () => {
    const t = task({ id: "1", role: "copywriter" });
    const it = input({ all: [t] });
    const [due, ...rest] = owed(it);
    assert.deepEqual([due?.by, due?.key, rest.length], ["planner", "role:1:copywriter", 0]);
    assert.match(due?.note ?? "", /meant for the copywriter, a role this team no longer has/);
    assert.deepEqual(owed(input({ all: [t], roles: [...roles, "copywriter"] })), []);
    const said = summary([t], { approval: "agent", roles });
    assert.match(said, /Meant for a role this team no longer has, so nobody can claim them: #1 Task 1 \(the copywriter\)\. Give each to someone else/);
    assert.doesNotMatch(summary([t], { approval: "agent", roles: [...roles, "copywriter"] }), /no longer has/);
  });
  test("new work waits for a branch in review on the same files; work sent back doesn't", () => {
    const review = inReview({ id: "9", files: ["src/a/"] });
    const fresh = task({ id: "1", files: ["src/a/b.ts"] });
    const over = { branches: { [review.branch as string]: branch({ queued: true }) } };
    assert.deepEqual(owed(input({ all: [review, fresh], starts: [start(fresh)], ...over })), []);
    const back = { ...fresh, branch: "a6g/b1-x", sha: SHA };
    assert.equal(owed(input({ all: [review, back], starts: [start(back)], ...over })).length, 1);
  });
});

describe("what's done about it", () => {
  const t = inReview({ id: "1" });
  const key = `review:1:${SHA.slice(0, 12)}`;
  const what = (it: DispatchInput): string[] => next(it, owed(it)).map((x) => x.what);

  test("a start happens once, is tried again when it ended with nothing, and then the planner hears", () => {
    assert.deepEqual(what(reviewOf(t)), ["do"]);
    const started = { ledger: [entry(key)] };
    assert.deepEqual(what(reviewOf(t, {}, { ...started, members: [member(key)] })), [], "under way");
    const once = member(key, { atWork: false });
    assert.deepEqual(what(reviewOf(t, {}, { ...started, members: [once] })), ["do"], "ended with no verdict");
    const it = reviewOf(t, {}, { ...started, members: [once, { ...once, thread: "2" }] });
    const steps = next(it, owed(it));
    assert.ok(steps.some((s) => s.what === "tell" && /2 members started/.test(s.why ?? "")));
    assert.ok(!steps.some((s) => s.what === "do"));
  });

  test("late: the planner hears once, and code keeps trying", () => {
    const late = inReview({ id: "1" }, 90);
    assert.deepEqual(what(reviewOf(late)), ["do", "tell"]);
    assert.deepEqual(what(reviewOf(late, {}, { ledger: [entry(key, "told")] })), ["do"]);
  });

  test("a task no role may change the files of is the planner's, not a start", () => {
    const x = task({ id: "1", files: ["infra/main.tf"] });
    const dues = (offLane: Record<string, string[]>) => owed(input({ all: [x], offLane }));
    const [due, ...more] = dues({ "1": ["builder"] });
    assert.deepEqual([due?.key, due?.by, due?.action, more.length], ["lane:1:1", "planner", "decide", 0]);
    assert.match(due?.note ?? "", /infra\/main\.tf.*a6g task edit 1 --files/);
    assert.deepEqual(dues({}).length, 0);
    // Held out of code's hands, it's still nobody's to be started on.
    const held = owed(input({ all: [{ ...x, handsOff: { at: ago(5), by: "planner", reason: "" } }], offLane: { "1": ["builder"] } }));
    assert.deepEqual(
      held.map((d) => d.action),
      ["decide"]
    );
  });

  test("late counts from when nothing but code kept it waiting", () => {
    const late = inReview({ id: "1" }, 90);
    const held = (min: number) => ({ before: { [key]: { heldTill: ago(min) } } });
    assert.deepEqual(what(reviewOf(late, {}, held(1))), ["do"], "a busy Mac or a used-up subscription held it until a minute ago");
    assert.deepEqual(what(reviewOf(late, {}, held(61))), ["do", "tell"], "and an hour ago");
    // A start is due when the pace has room for it, however long ago its task was approved.
    const x = task({ id: "1", history: [{ at: ago(300), by: "approver", what: "", from: "proposed", to: "approved" }] });
    const at = (before: DispatchInput["before"]) => what(input({ all: [x], starts: [{ id: "1", role: "builder", size: "M", cost: 1 }], before }));
    assert.deepEqual(at({}), ["do"], "the first look at which it may start");
    assert.deepEqual(at({ "start:1:1": { heldTill: ago(30) } }), ["do"]);
    assert.deepEqual(at({ "start:1:1": { heldTill: ago(61) } }), ["do", "tell"]);
  });

  test("a merge that ended without a word is queued once more, and then the planner hears", () => {
    const merged = `merge:1:${SHA.slice(0, 12)}`;
    const at = (facts: Partial<BranchFacts>, ...ledger: LedgerEntry[]) => what(reviewOf(t, { review: approved(), ...facts }, { ledger }));
    assert.deepEqual(at({ queued: true }, entry(merged)), [], "in the queue: once for a commit");
    assert.deepEqual(at({}, entry(merged)), ["do"], "its process is gone and left no result");
    assert.deepEqual(at({}, entry(merged), entry(merged)), ["tell"]);
    assert.deepEqual(at({}, entry(merged), entry(merged), entry(merged, "told")), []);
  });

  test("how often it's tried before the planner hears is the map's to say", () => {
    const once = member(key, { atWork: false });
    const at = (tries: number, members: MemberNow[]) =>
      what(reviewOf(t, {}, { map: map({ handoffs: { review: { wakeAfterTries: tries } } }), ledger: [entry(key)], members }));
    assert.deepEqual(at(1, [once]), ["tell"], "after one");
    const twice = [once, { ...once, thread: "2" }];
    assert.deepEqual(at(3, twice), ["do"], "a third");
    assert.deepEqual(at(3, [...twice, { ...once, thread: "3" }]), ["tell"]);
  });

  test("a step that gave no verdict is run again, then the planner hears why, and one put right is tried afresh", () => {
    const steps = { scan: { run: "sh scan.sh", gives: "check" } };
    const own = map({ steps, checks: { scan: { title: "Scan it", before: "merging", do: ["run scan"] } } });
    const at = (version: string, members: MemberNow[] = []) => {
      const it = reviewOf(t, { review: approved() }, { map: own, steps: { scan: version }, members });
      return next(it, owed(it));
    };
    const [first] = at("v1");
    assert.equal(first?.what, "do");
    const ended = (thread: string) => member(first?.due.key ?? "", { role: "step", atWork: false, thread, said: "scan.sh: not found" });
    assert.deepEqual(
      at("v1", [ended("1")]).map((x) => x.what),
      ["do"]
    );
    const [told] = at("v1", [ended("1"), ended("2")]);
    assert.equal(told?.what, "tell");
    assert.match(told?.why ?? "", /the step scan was run 2 times and gave no verdict \(scan\.sh: not found\)/);
    assert.deepEqual(
      at("v2", [ended("1"), ended("2")]).map((x) => x.what),
      ["do"],
      "put right"
    );
  });

  test("a merge that landed and left its task open is the planner's, and isn't queued again", () => {
    const merge = { result: "merged", message: "next was abc. The remote refused the push.", sha: "abc1234", at: ago(1) };
    const [due, ...rest] = owed(reviewOf(t, { review: approved(), merge }));
    assert.deepEqual([due?.by, due?.key, rest.length], ["planner", `unclosed:1:${SHA.slice(0, 12)}`, 0]);
    assert.match(due?.note ?? "", /merged at abc1234, and task 1 is still open: .*refused the push/);
  });

  test("a start T3 Code keeps failing is left for the rest of the hour, and the planner hears once", () => {
    const failed = (min: number): LedgerEntry => ({ ...entry(key, "failed"), at: ago(min) });
    assert.deepEqual(what(reviewOf(t, {}, { ledger: [failed(1), failed(2)] })), ["do"]);
    assert.deepEqual(what(reviewOf(t, {}, { ledger: [failed(1), failed(2), failed(3)] })), ["wait", "tell"]);
    assert.deepEqual(what(reviewOf(t, {}, { ledger: [failed(1), failed(2), failed(3), entry(key, "told")] })), ["wait"]);
    assert.deepEqual(what(reviewOf(t, {}, { ledger: [failed(61), failed(62), failed(63)] })), ["do"], "an hour on");
  });

  test("a task that members keep giving back is the planner's after two, until they or the operator touch it", () => {
    const back = (n: number, by = "builder") =>
      task({
        id: "1",
        history: [
          { at: ago(50), by: "approver", what: "", from: "proposed", to: "approved" },
          ...Array.from({ length: n }, (_, i) => ({ at: ago(40 - i * 10), by, what: "released", from: "building", to: "approved" })),
        ],
      });
    const gone = (i: number) => member(`start:1:${i + 1}`, { role: "builder", atWork: false, settled: true, at: ago(45 - i * 10), thread: String(i) });
    const at = (x: Task, members: MemberNow[]) => what(input({ all: [x], starts: [{ id: "1", role: "builder", size: "M", cost: 1 }], members }));
    assert.deepEqual(at(back(1), [gone(0)]), ["do"]);
    assert.deepEqual(at(back(2), [gone(0), gone(1)]), ["tell"]);
    const noted = back(2);
    noted.history.push({ at: ago(5), by: "planner", what: "added a note" });
    assert.deepEqual(at(noted, [gone(0), gone(1)]), ["do"], "the planner has looked at it");
  });

  test("a task whose tries are used up is the planner's, takes no place in line, and is code's again once it's touched", () => {
    const x = task({ id: "1", history: [{ at: ago(55), by: "approver", what: "", from: "proposed", to: "approved" }] });
    const gone = (min: number) => member("start:1:1", { role: "builder", atWork: false, ended: ago(min - 1), at: ago(min), thread: `gone-${min}` });
    const [members, own] = [[gone(50), gone(40)], map()];
    assert.equal(outOfTries(own, x, members.slice(1)), false, "one try is left");
    assert.equal(outOfTries(own, x, members), true);
    assert.equal(outOfTries(map({ mode: "off" }), x, members), false, "the planner's to start: code has no tries at it");
    // Out of the pace's line, it's still said, once, and listed for the planner until it's touched.
    const at = (t: Task, some: MemberNow[], ledger: LedgerEntry[] = []) => {
      const it = input({ all: [t], members: some, ledger });
      const dues = owed(it).filter((d) => d.key.startsWith("start:"));
      return { steps: next(it, dues), planner: forPlanner(it, dues) };
    };
    const { steps, planner } = at(x, members);
    assert.deepEqual(
      steps.map((s) => s.what),
      ["tell"]
    );
    assert.match(steps[0]?.why ?? "", /2 members started for it ended without doing it/);
    assert.match(planner.join("\n"), /start:1:1/);
    const told = { ...entry(steps[0]?.due.key ?? "", "told"), at: ago(30) };
    assert.deepEqual(at(x, members, [told]).steps, [], "told once");
    assert.match(at(x, members, [told]).planner.join("\n"), /start:1:1/, "and still theirs");
    const late = at(x, members, [{ ...entry("start:1:1", "told"), at: ago(45) }]).steps;
    assert.equal(late[0]?.what, "tell", "hearing that it was late isn't hearing that its tries are used up");
    // A note from the planner or the operator, or giving it back to code, is a fresh go at it; and the end of that one is
    // told again.
    const noted = { ...x, history: [...x.history, { at: ago(20), by: "operator", what: "gave it back to code" }] };
    assert.equal(outOfTries(own, noted, members), false);
    assert.deepEqual(
      next(input({ ledger: [told] }), owed(input({ all: [noted], starts: [{ id: "1", role: "builder", size: "M", cost: 1 }], members }))).map(
        (s) => s.what
      ),
      ["do"]
    );
    const again = at(noted, [...members, gone(15), gone(10)], [told]);
    assert.deepEqual(
      again.steps.map((s) => s.what),
      ["tell"]
    );
  });

  test("a member that has shown nothing for long is the planner's, with where to look", () => {
    const working = member(key, { title: "r1 · Task 1", thread: "th-1", quiet: 50 });
    const at = (quiet: number) => owed(reviewOf(t, {}, { members: [{ ...working, quiet }], quietMin: 45 })).filter((d) => d.key.startsWith("quiet:"));
    assert.deepEqual(at(44), []);
    assert.equal(at(50)[0]?.by, "planner");
    assert.match(at(50)[0]?.note ?? "", /"r1 · Task 1" \(thread th-1\) has shown nothing for 50 min/);
  });

  test("off does nothing, shadow writes down once what it would, and half takes odd tasks", () => {
    const at = (mode: string, x = t, ledger: LedgerEntry[] = []) => what(reviewOf(x, {}, { map: map({ mode }), ledger }));
    assert.deepEqual(at("off"), []);
    assert.deepEqual(at("shadow"), ["would"]);
    assert.deepEqual(at("shadow", t, [entry(key, "would")]), []);
    assert.deepEqual(at("half"), ["do"]);
    assert.deepEqual(at("half", inReview({ id: "2" })), []);
  });

  test("a builder that stopped while it held its task is the planner's at once", () => {
    const held = task({ id: "1", status: "building", claim: { role: "builder", machine: "m", worktree: "/w", at: ago(5), until: ago(-30) } });
    const it = input({ all: [held], members: [member("start:1:1", { role: "builder", atWork: false, ended: ago(1) })] });
    assert.deepEqual(
      owed(it).map((d) => `${d.by} ${d.key}`),
      ["planner stopped:start:1:1"]
    );
    assert.deepEqual(owed({ ...it, members: [member("start:1:1", { role: "builder" })] }), [], "still at work");
  });
});

describe("batches, passes and schedules", () => {
  const score = { pain: 1 } as unknown as Task["score"];
  const proposal = (id: string, min: number) =>
    task({ id, kind: "bug", status: "proposed", score, history: [{ at: ago(min), by: "planner", what: "", from: "triage", to: "proposed" }] });
  test("one approver for all that waits, once no more are arriving, and never two", () => {
    const all = [proposal("1", 30), proposal("2", 8)];
    const due = owed(input({ all }));
    assert.deepEqual(due[0]?.tasks, ["1", "2"]);
    assert.deepEqual(owed(input({ all: [...all, proposal("3", 1)] })), [], "one has just arrived");
    assert.deepEqual(owed(input({ all, running: { approver: 1 } })), []);
    assert.deepEqual(owed(input({ all, roles: ["planner", "builder", "reviewer"] })), [], "no approver on the team");
  });
  test("ideas are the planner's in flow and code's in fast, and never right after a pass that brought none", () => {
    const low = { minIdeas: 3, lastIdeas: null };
    assert.deepEqual(
      owed(input(low)).map((d) => d.by),
      ["planner"]
    );
    assert.deepEqual(
      owed(input({ ...low, map: map({ extends: "fast" }) })).map((d) => d.by),
      ["code"]
    );
    assert.deepEqual(owed(input({ ...low, lastIdeas: { started: ago(60), ended: ago(30) } })), []);
    assert.deepEqual(owed(input({ ...low, budgetBound: true })), []);
  });
  test("a journey that needs a walk gets one walker at a time, after its audit, and the planner hears when none can start or none records", () => {
    const journey = task({ id: "1", kind: "journey", status: "approved" });
    const done = task({ id: "2", parent: "1", status: "done" });
    const walk = { journey: "1", done: 1, since: ago(30), device: "desktop" as const, missing: "journey 1 has 1 clean walk", over: null };
    const audited = { ledger: [entry("journey:1:1")] };
    const at = (over: Partial<DispatchInput> = {}) => input({ all: [journey, done], roles: [...roles, "walker"], walks: [walk], ...audited, ...over });
    const [due] = owed(at()).filter((d) => d.event === "journey.unwalked");
    assert.ok(due);
    assert.deepEqual([due.key, due.role, due.by, due.device], ["walk:1:1", "walker", "code", "desktop"]);
    assert.match(
      briefFor(due, { home: "/nowhere", team: { branch: "main", review: {} } as never, all: [journey] }),
      /^Walk journey 1 on a desktop: a6g walk start 1 .*--device desktop/
    );
    const walks = (over: Partial<DispatchInput>) => keys(owed(at(over)).filter((d) => d.event === "journey.unwalked"));
    assert.deepEqual(walks({ walks: [] }), [], "walked enough, or walks are off");
    assert.deepEqual(walks({ ledger: [] }), [], "its audit starts in this same pass");
    assert.deepEqual(walks({ ledger: [{ ...entry("journey:1:1"), result: "failed" }] }), [], "or is tried again");
    assert.equal(walks({ ledger: [], members: [member("journey:1:1", { task: "1", atWork: false })] }).length, 1, "it has ended");
    assert.deepEqual(walks({ members: [member("journey:1:1", { task: "1", atWork: true })] }), [], "its audit is still going");
    assert.deepEqual(walks({ all: [journey, done, task({ id: "3", parent: "1" })] }), [], "work under it is open again");
    assert.deepEqual(walks({ roles }), [], "no walker on the team");
    const [over] = owed(at({ walks: [{ ...walk, over: "walks have taken 11%" }] })).filter((d) => d.event === "journey.unwalked");
    assert.deepEqual([over?.by, over?.action, over?.note], ["planner", "decide", "journey 1 has 1 clean walk; walks have taken 11%"]);
    // A walker that ended without a record is tried once more, and then it's the planner's.
    const after = (ended: number, running = false) => {
      const members = [...Array(ended)].map((_, i) => member("walk:1:1", { task: "1", thread: `w${i}`, atWork: false }));
      const look = at({ members: running ? [...members, member("walk:1:1", { task: "1", atWork: true })] : members });
      return next(look, owed(look))
        .filter((x) => x.due.event === "journey.unwalked")
        .map((x) => x.what);
    };
    assert.deepEqual([after(0), after(0, true), after(1), after(2)], [["do"], [], ["do"], ["tell"]]);
  });
  test("a pause that lets a journey finish waits for its audit, and starts nobody else's", () => {
    const journey = task({ id: "1", kind: "journey", status: "approved" });
    const done = task({ id: "2", parent: "1", status: "done", history: [{ at: ago(5), by: "merge", what: "", from: "review", to: "done" }] });
    const hold = (journeys: string[]) => ({ control: "c", scope: "journeys" as const, tasks: [], journeys, since: ago(1), by: "operator", note: "" });
    const at = (journeys: string[]) => keys(owed(input({ all: [journey, done], hold: hold(journeys) })));
    assert.deepEqual(
      at(["1"]).map((k) => k.replace(/^\w+ /, "")),
      ["journey:1:1"]
    );
    assert.deepEqual(at(["9"]), []);
  });
  test("a schedule has one turn a day, a cycle or so many merges", () => {
    assert.equal(turnOf("week", { now: Date.parse("2026-12-22T12:00:00"), cycles: 0, merged: 0 }), "2026-12-21");
    assert.equal(turnOf("cycle", { now: NOW, cycles: 0, merged: 0 }), null);
    assert.equal(turnOf("10 merges", { now: NOW, cycles: 0, merged: 25 }), "merges 2");
    assert.equal(turnOf("10 merges", { now: NOW, cycles: 0, merged: 9 }), null);
    const own = map({
      mode: "off",
      extends: "classic",
      schedules: { deps: { title: "Look at packages", every: "week", do: ["start ux-specialist"], by: "code" } },
    });
    const it = input({ map: own });
    const first = next(it, owed(it));
    assert.deepEqual(
      first.map((x) => x.what),
      ["do"]
    );
    assert.deepEqual(next({ ...it, ledger: [entry(first[0]?.due.key ?? "")] }, owed(it)), [], "once a turn");
    // One that can't be done (no place is free, say) has waited since it was first tried, and not since this look.
    const key = first[0]?.due.key ?? "";
    const late = (min: number) => ({ ...it, waited: { [key]: ago(min) } });
    assert.deepEqual(
      [59, 61].map((min) => next(late(min), owed(late(min))).map((x) => x.what)),
      [["do"], ["do", "tell"]]
    );
  });
});

describe("a hand-off a team adds about what the factory does itself", () => {
  const adds = (on: string, more: Record<string, unknown> = {}) =>
    map({ handoffs: { mine: { title: "Say so", from: "done", to: "done", on, by: "code", do: ["notify"], ...more } } });
  const mine = (on: string, over: Partial<DispatchInput>, more?: Record<string, unknown>) =>
    owed(input({ map: adds(on, more), ...over })).filter((d) => d.handoff === "mine");
  const past = (min: number, by: string, from: string, to: string) =>
    task({ id: "1", status: to as Task["status"], history: [{ at: ago(min), by, what: "", from, to }] as Task["history"] });

  test("is due once for each time it happened, within the day, and with nothing about any other", () => {
    const answered = task({ id: "1", notes: [{ at: ago(5), by: "operator", text: "Yes", kind: "answer" }] as unknown as Task["notes"] });
    const filed = (body: string) => task({ id: "1", by: "merge-queue", body, createdAt: ago(5) });
    const cases: [string, Task][] = [
      ["lease.expired", past(5, "watchdog", "building", "approved")],
      ["wait.over", past(5, "watchdog", "blocked", "approved")],
      ["journey.proven", { ...past(5, "planner", "review", "done"), kind: "journey" }],
      ["question.answered", answered],
      ["checks.failed", filed("It broke.")],
      ["test.flaky", filed("(a6g: verify:flaky:x)")],
      [
        "direction.answered",
        task({ id: "1", kind: "direction", proposal: { answer: { at: ago(5), verdict: "accepted" } } as unknown as NonNullable<Task["proposal"]> }),
      ],
    ];
    for (const [on, t] of cases) {
      const due = mine(on, { all: [t] });
      assert.deepEqual(
        due.map((d) => `${d.by} ${d.action} ${d.task?.id}`),
        ["code notify 1"],
        on
      );
      assert.deepEqual(next(input({ map: adds(on), ledger: due.map((d) => entry(d.key)) }), due), [], `${on}: once`);
      for (const [other] of cases) if (other !== on) assert.deepEqual(mine(other, { all: [t] }), [], `${other} on ${on}`);
      // Held out of code's hands: being told of it goes on, and starting somebody is the planner's.
      const held = [{ ...t, handsOff: { by: "operator", at: ago(1), reason: "" } } as unknown as Task];
      const by = (action: string) => mine(on, { all: held }, { do: [action] }).map((d) => `${d.by} ${d.action}`);
      const open = !["done", "rejected"].includes(t.status);
      assert.deepEqual([by("notify"), by("start reviewer")], [["code notify"], [`${open ? "planner" : "code"} start reviewer`]], `${on}, held`);
    }
    assert.deepEqual(mine("lease.expired", { all: [past(3000, "watchdog", "building", "approved")] }), [], "long over");
  });

  test("about a member that waits on someone, or has gone quiet, says which", () => {
    const stuck: DispatchInput["stuck"] = [{ event: "member.waiting", key: "th-1", title: "b1 · Task 1", since: ago(9) }];
    assert.match(mine("member.waiting", { stuck })[0]?.note ?? "", /"b1 · Task 1"/);
    assert.deepEqual(mine("member.quiet", { stuck }), []);
  });

  test("starts only a role that's there, and nothing while the team is held", () => {
    const all = [past(5, "watchdog", "building", "approved")];
    const start = { do: ["start ux-specialist"] };
    assert.equal(mine("lease.expired", { all }, start)[0]?.role, "ux-specialist");
    assert.deepEqual(mine("lease.expired", { all, roles: ["planner"] }, start), []);
    assert.deepEqual(mine("lease.expired", { all, hold: { scope: "tasks", tasks: [], journeys: [] } as unknown as DispatchInput["hold"] }, start), []);
  });
});

test("quiet ticks alone: everything routine is the planner's, but for what someone is at already", () => {
  const t = inReview({ id: "1" });
  for (const mode of ["off", "shadow"]) {
    const it = reviewOf(t, {}, { map: map({ mode, ticks: "quiet" }) });
    assert.match(forPlanner(it, owed(it)).join("; "), /Start the review/, mode);
    const at = { ...it, begun: [{ role: "reviewer", task: "1" }] };
    assert.deepEqual(forPlanner(at, owed(at)), [], `${mode}: under way`);
    assert.deepEqual(
      next(it, owed(it)).filter((x) => x.what !== "would"),
      [],
      `${mode}: code does nothing`
    );
  }
});

test("what waits for the planner, and nothing that code takes", () => {
  const t = inReview({ id: "1" });
  const it = reviewOf(t);
  assert.deepEqual(forPlanner(it, owed(it)), []);
  const off = { ...it, map: map({ mode: "off" }) };
  assert.match(forPlanner(off, owed(off)).join("; "), /Start the review/);
  const more = { ...it, all: [t, task({ id: "2", status: "triage" }), task({ id: "3", status: "blocked" })] };
  assert.deepEqual(
    forPlanner(more, owed(more), { requests: 2 }).map((line) => line.split(" ").slice(0, 2).join(" ")),
    ["2 new", "blocked #3", "triage #2"]
  );
  assert.match(forPlanner(input({ all: [task({ status: "done" })] }), []).join(), /nothing open/);
});

test("how two halves went: first-time approvals and waits, from the tasks' own histories", () => {
  const went = (id: string, events: [number, string, string, string?][], status = "done") =>
    task({
      id,
      status: status as Task["status"],
      history: events.map(([min, by, from, to]) => (to ? { at: ago(min), by, what: "", from, to } : { at: ago(min), by, what: from })) as Task["history"],
    });
  const all = [
    went("1", [
      [100, "builder", "building", "review"],
      [90, "reviewer", "review approved"],
      [80, "merge-queue", "review", "done"],
    ]),
    went(
      "3",
      [
        [100, "builder", "building", "review"],
        [80, "reviewer", "review", "approved"],
        [60, "builder", "building", "review"],
        [50, "reviewer", "review approved"],
      ],
      "review"
    ),
    // Begun before the period: it went partly the old way.
    went("5", [
      [900, "builder", "building", "review"],
      [100, "builder", "building", "review"],
      [90, "reviewer", "review approved"],
    ]),
  ];
  assert.deepEqual(wentOf(all, { since: NOW - 200 * 60_000 }), { tasks: 2, merged: 1, firstTime: 1, waits: [10, 20, 10] });
  assert.match(
    wentWords(wentOf(all, { since: NOW - 200 * 60_000 })),
    /2 reviewed, 50% approved first time, 1 merged; a hand-in to its verdict took 10 min/
  );
  assert.equal(wentWords(wentOf([], { since: 0 })), "none reviewed yet");
});

test("the task some words are for is the first they name", () => {
  const cases: [string, string | null][] = [
    ["Review #12.", "12"],
    ["Build task 12", "12"],
    ["b12 · Say hello", "12"],
    ["a6g/t-12-say-hello", "12"],
    ["branch a6g/x-docs-writer-12-guide", "12"],
    ["Build task 14. #1 is under way: leave those files alone.", "14"],
    ["Build task 14 for the v1 API", "14"],
    ["For the v1-api, build task 14", "14"],
    ["Review #120", "120"],
    ["version 12.4", null],
    ["12 pages", null],
  ];
  for (const [text, id] of cases) assert.equal(taskIn(text), id, text);
});

test("a member is told every note left for its role, whenever it was left", () => {
  const notes = [
    { at: ago(500), by: "planner", text: "Use the old client.", for: "builder" },
    { at: ago(400), by: "planner", text: "Look at the lease first.", for: "reviewer" },
  ];
  const t = task({ id: "1", notes, history: [{ at: ago(60), by: "approver", what: "", from: "proposed", to: "approved" }] });
  const [due] = owed(input({ all: [t], starts: [{ id: "1", role: "builder", size: "M", cost: 1 }] }));
  const brief = briefFor(due as Due, { home: "/nowhere", team: { branch: "next", review: { maxRounds: 3 } } as never, all: [t] });
  assert.match(brief, /From the planner: Use the old client\./);
  assert.doesNotMatch(brief, /lease/);
});
