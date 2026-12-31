// Direction proposals (lib/tasks/direction.ts, lib/commands/direction.ts): a draft and what it must hold, when a pass
// is due, the commands from ask to done, what the operator's answer does, and what the planner reads each wake.
import { a6g, baseTeam, git, makeRepo, tmp } from "./helpers.ts";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import type { RawTeam } from "../lib/config.ts";
import { agreementFrom, DEFAULT_AGREEMENT, directionSetting, normalised, RESERVED } from "../lib/tasks/agreement.ts";
import { agreementControl } from "../lib/tasks/controls.ts";
import { locksDir } from "../lib/paths.ts";
import { decisionsSince } from "../lib/tasks/answer.ts";
import { seatsFor, settlesUnder } from "../lib/tasks/council.ts";
import {
  amendedDirection,
  answerDirection,
  askDirection,
  directionContext,
  directionDue,
  directionOptions,
  type DirectionState,
  draftFrom,
  heldUntil,
  optionOfVerdict,
  proposalWaiting,
} from "../lib/tasks/direction.ts";
import { fileStore } from "../lib/tasks/files.ts";
import { claimRefusal, type Cycle, moveRefusal, newTask, OPERATOR, type Task } from "../lib/tasks/model.ts";
import { answer } from "../lib/tasks/answer.ts";

const NOW = Date.parse("2026-11-29T12:00:00.000Z");
const days = (n: number): string => new Date(NOW - n * 24 * 60 * 60_000).toISOString();

export const DRAFT = {
  kind: "expand",
  headline: "Let a group book a class together, not one person at a time",
  now: "The app books one person into one class.",
  becomes: "The app books people into classes, alone or as a group that pays once.",
  why: [
    { ground: "A third of requests in the last month ask to book for friends", source: "requests r4, r9, r12" },
    { ground: "Booking is done and verified for one person", source: "journey #3" },
  ],
  opportunities: [{ what: "Group bookings", who: "people who train together", evidence: "requests r4, r9", size: "M" }],
  risks: [
    { what: "Waiting lists wait a cycle longer", likelihood: "high", impact: "medium", mitigation: "the smaller step first" },
    { what: "Payments split between people", likelihood: "medium", impact: "high", mitigation: "one payer per group" },
  ],
  first: [{ title: "Book for a group", does: "lets one person book seats for friends and pay once" }],
  cost: "two journeys, about twelve tasks; a fifth of the week's budget",
  smaller: { what: "Book two seats for yourself and one friend", becomes: "The app books a person and one friend into a class." },
  sources: ["requests r4, r9, r12", "journey #3"],
};

const state = (fields: Partial<DirectionState> = {}): DirectionState => ({
  setting: { reviews: "on", every: 3 },
  mode: "cycles",
  min: 5,
  running: 0,
  lastPass: null,
  budgetBound: false,
  cycles: [],
  idleSince: null,
  ...fields,
});
let n = 0;
const task = (fields: Partial<Task> = {}): Task =>
  ({
    ...newTask({ team: "fixture", title: `Task ${++n}`, kind: "feature", status: "approved", by: "planner" }),
    id: String(n),
    version: 1,
    createdAt: days(30),
    ...fields,
  }) as Task;
const cycle = (at: string, done: string[]): Cycle => ({ id: `c${++n}`, version: 1, team: "fixture", report: "", done, at });

describe("a direction proposal's draft", () => {
  test("a complete draft is taken; a short one says everything it misses at once", () => {
    const draft = draftFrom(DRAFT, "innovator");
    assert.ok(!("problems" in draft));
    assert.equal(draft.headline, DRAFT.headline);
    assert.deepEqual(directionOptions(draft), [
      "Scope increase: Let a group book a class together, not one person at a time",
      "The smaller step: Book two seats for yourself and one friend",
      "Keep going as now",
    ]);
    assert.equal(optionOfVerdict(draft, "accept"), "a");
    assert.equal(optionOfVerdict(draft, "smaller"), "b");
    assert.equal(optionOfVerdict(draft, "later"), "c");
    const short = draftFrom({ kind: "sideways", headline: "x", why: [{ ground: "one" }], becomes: DRAFT.now, now: DRAFT.now }, "innovator");
    assert.ok("problems" in short);
    const said = short.problems.join("\n");
    for (const words of [
      "kind:",
      "why[0].source",
      "opportunities",
      "risks",
      "first",
      "cost",
      "sources",
      "becomes: it's the same as now",
      "why (the grounds",
    ])
      assert.ok(said.includes(words), `${words} in\n${said}`);
    const noSmaller = draftFrom({ ...DRAFT, smaller: null }, "innovator");
    assert.ok(!("problems" in noSmaller));
    assert.deepEqual(directionOptions(noSmaller).length, 2);
    assert.equal(optionOfVerdict(noSmaller, "no"), "b");
  });

  test("direction is a topic always the operator's: a council on it advises, and its seats lead with their intent", () => {
    assert.ok(RESERVED.includes("direction"));
    assert.equal(settlesUnder(DEFAULT_AGREEMENT, "direction").settles, false);
    assert.deepEqual(
      seatsFor("direction", "high").map((s) => s.seat),
      ["operator", "user", "skeptic", "business", "risk"]
    );
    assert.equal("problem" in agreementFrom({ level: "balanced", topics: { direction: "decide" } }), true);
  });

  test("the agreement says how often: by the team's mode unless set, and checked", () => {
    assert.deepEqual(directionSetting(DEFAULT_AGREEMENT, "cycles"), { reviews: "on", every: 3 });
    assert.deepEqual(directionSetting(DEFAULT_AGREEMENT, "finish"), { reviews: "asked", every: 3 });
    const set = agreementFrom({ level: "balanced", topics: {}, direction: { reviews: "off", every: 2 } });
    assert.ok(!("problem" in set));
    assert.deepEqual(set.direction, { reviews: "off", every: 2 });
    assert.deepEqual(normalised(set).direction, { reviews: "off", every: 2 });
    assert.match(
      (agreementFrom({ level: "balanced", direction: { reviews: "often" } }) as { problem: string }).problem,
      /Direction proposals: on, asked, off/
    );
    assert.match((agreementFrom({ level: "balanced", direction: { reviews: "on", every: 40 } }) as { problem: string }).problem, /every 1 to 12 cycles/);
  });
});

describe("when a direction pass is due", () => {
  test("the queue running thin: under the minimum, and the last pass brought fewer than two ideas the planner kept", () => {
    const pass = { started: days(1), ended: new Date(NOW - 20 * 60 * 60_000).toISOString() };
    const ideas = [task({ by: "innovator", createdAt: days(1), status: "rejected" }), task({ by: "innovator", createdAt: days(1), status: "triage" })];
    const due = directionDue(ideas, state({ lastPass: pass }), NOW);
    assert.ok(due && "trigger" in due);
    assert.equal(due.trigger, "thin");
    assert.match(due.why, /the ideas queue is at 1, under the 5 the team keeps, and the last innovation pass brought 1 idea the planner kept/);
    // An innovator at work, or a queue at its minimum, is no reason.
    assert.equal(directionDue(ideas, state({ lastPass: pass, running: 1 }), NOW), null);
    const full = [...ideas, ...Array.from({ length: 5 }, () => task({ status: "proposed", createdAt: days(40) }))];
    assert.equal(directionDue(full, state({ lastPass: pass }), NOW), null);
  });

  test("most of two weeks' ideas rejected is the direction running thin too", () => {
    const filed = Array.from({ length: 6 }, (_, i) =>
      task({ by: i % 2 ? "business-lead" : "innovator", createdAt: days(3), status: i < 4 ? "rejected" : "approved" })
    );
    const queue = Array.from({ length: 5 }, () => task({ status: "approved", createdAt: days(40) }));
    const due = directionDue([...filed, ...queue], state(), NOW);
    assert.ok(due && "trigger" in due);
    assert.match(due.why, /of the 6 ideas filed in the last two weeks, 4 were rejected/);
  });

  test("a step back after some cycles, the latest with a journey done; and a day with nothing to build", () => {
    const journey = task({ kind: "journey", status: "done" });
    const full = Array.from({ length: 5 }, () => task({ status: "approved" }));
    const cycles = [cycle(days(9), []), cycle(days(6), []), cycle(days(2), [journey.id])];
    const due = directionDue([journey, ...full], state({ cycles }), NOW);
    assert.ok(due && "trigger" in due);
    assert.equal(due.trigger, "cycles");
    assert.match(due.why, new RegExp(`3 cycles have closed since the team began, the latest with journey #${journey.id} done`));
    // The latest without a journey done, or fewer than the setting's, waits.
    assert.equal(directionDue([journey, ...full], state({ cycles: [...cycles, cycle(days(1), [])] }), NOW), null);
    assert.equal(directionDue([journey, ...full], state({ cycles, setting: { reviews: "on", every: 4 } }), NOW), null);
    const idle = directionDue(full, state({ idleSince: days(2) }), NOW);
    assert.ok(idle && "trigger" in idle);
    assert.equal(idle.trigger, "idle");
    assert.equal(directionDue(full, state({ idleSince: new Date(NOW - 3 * 60 * 60_000).toISOString() }), NOW), null);
  });

  test("held: one under way, one asked for this week, not now in force, the budget; never when the agreement says otherwise", () => {
    const full = Array.from({ length: 5 }, () => task({ status: "approved" }));
    const idle = state({ idleSince: days(2) });
    const open = task({ kind: "direction", status: "researching", createdAt: days(10) });
    assert.deepEqual(directionDue([...full, open], idle, NOW), { held: `#${open.id} is under way` });
    const recent = task({ kind: "direction", status: "rejected", createdAt: days(3) });
    assert.match((directionDue([...full, recent], idle, NOW) as { held: string }).held, /one a week at most/);
    // Nothing would be due: nothing is held, either.
    assert.equal(directionDue([...Array.from({ length: 5 }, () => task({ status: "approved" })), recent], state(), NOW), null);
    const later = task({
      kind: "direction",
      status: "rejected",
      createdAt: days(20),
      proposal: {
        trigger: "idle",
        why: "",
        focus: null,
        draft: null,
        business: null,
        answer: { verdict: "later", wording: null, until: days(-10), reason: "", by: OPERATOR, at: days(19) },
      },
    });
    assert.equal(heldUntil([later], NOW), days(-10));
    assert.match((directionDue([...full, later], idle, NOW) as { held: string }).held, /the operator said not now until/);
    assert.match((directionDue(full, { ...idle, budgetBound: true }, NOW) as { held: string }).held, /budget has room only for the work under way/);
    assert.equal(directionDue(full, { ...idle, setting: { reviews: "asked", every: 3 } }, NOW), null);
    assert.equal(directionDue(full, { ...idle, setting: { reviews: "off", every: 3 } }, NOW), null);
  });
});

describe("the direction file, amended", () => {
  const accepted = (verdict: "accept" | "smaller", wording: string): Pick<Task, "id" | "proposal"> => {
    const draft = draftFrom(DRAFT, "innovator");
    assert.ok(!("problems" in draft));
    return {
      id: "41",
      proposal: {
        trigger: "asked",
        why: "",
        focus: null,
        draft,
        business: null,
        answer: { verdict, wording, until: null, reason: "", by: OPERATOR, at: days(0) },
      },
    };
  };
  test("in place of the words it quoted, where they're there once; under the operator's amendments otherwise", () => {
    const file = "# Direction\n\n## What it's for\n\nThe app books one person into one class.\n";
    const swapped = amendedDirection(file, accepted("accept", "The app books groups."), days(0));
    assert.equal(swapped.replaced, true);
    assert.match(swapped.text, /## What it's for\n\nThe app books groups\.\n/);
    assert.match(swapped.text, /<!-- Amended by the operator on 29 Nov 2026: they accepted direction proposal #41 \(scope increase\)\. -->/);
    const added = amendedDirection("# Direction\n\nSomething else.\n", accepted("accept", "The app books groups."), days(0));
    assert.equal(added.replaced, false);
    assert.match(added.text, /## Amended by the operator\n\n### 29 Nov 2026: #41, scope increase\n\nThe app books groups\./);
    // The smaller step never replaces the whole move's quote: it's added.
    assert.equal(amendedDirection(file, accepted("smaller", "The app books a person and a friend."), days(0)).replaced, false);
  });
});

// --- The commands ----------------------------------------------------------------------------------------------------

function setup(
  raw: RawTeam = baseTeam({ board: "tasks", mode: "cycles", roles: { planner: {}, builder: {}, reviewer: {}, approver: {}, innovator: {} } })
) {
  const home = makeRepo(raw, { ".a6g/direction.md": "# Direction\n\n## What it's for\n\nThe app books one person into one class.\n" });
  const run = tmp("a6g-run-");
  const as = (role: string | null, cwd = home) => ({
    cwd,
    env: role ? { A6G_HOME_DIR: home, A6G_TEAM: "fixture", A6G_ROLE: role, A6G_RUN: run } : { A6G_RUN: run },
  });
  const store = () => fileStore(run, "fixture");
  const get = async (id: string): Promise<Task> => (await store().tasks.get(id)) as Task;
  const draftFile = join(tmp("a6g-draft-"), "proposal.json");
  writeFileSync(draftFile, JSON.stringify(DRAFT));
  return { home, run, as, store, get, draftFile };
}

describe("a6g direction", () => {
  test("from ask to done: the operator asks, the innovator drafts, the planner raises it, the operator accepts, the factory writes it", async () => {
    const { home, as, get, draftFile, store } = setup();
    // The planner asks only when one is due; the operator any time, one at a time.
    const early = await a6g(["direction", "ask"], as("planner"));
    assert.equal(early.code, 2);
    assert.match(early.out, /no direction pass is due/);
    const asked = await a6g(["direction", "ask", "--focus", "people who train together"], as(null));
    assert.equal(asked.code, 0, asked.out);
    assert.match(asked.out, /Direction pass #1 asked for: the operator asked for one/);
    assert.match((await a6g(["direction", "ask"], as(null))).out, /#1 is a direction proposal under way \(researching\): one at a time/);
    const t1 = await get("1");
    assert.equal(t1.kind, "direction");
    assert.equal(t1.title, "Direction proposal: people who train together");
    // Nobody approves it, claims it or moves it the usual way.
    assert.match(moveRefusal(t1, "approved", "approve", "approver", { all: [t1] }) ?? "", /is a direction proposal, which moves by a6g direction/);
    assert.match(moveRefusal(t1, "question", "status", "planner", { all: [t1] }) ?? "", /with no draft yet/);
    assert.match(claimRefusal({ ...t1, status: "approved" }, "builder", [t1]) ?? "", /is direction work, which the builder doesn't take/);
    // The innovator drafts it; only it (or the planner).
    assert.match(
      (await a6g(["direction", "draft", "1", "--file", draftFile], as("builder"))).out,
      /the innovator drafts a direction proposal; you're the builder/
    );
    const drafted = await a6g(["direction", "draft", "1", "--file", draftFile], as("innovator"));
    assert.equal(drafted.code, 0, drafted.out);
    assert.equal((await get("1")).title, `Direction proposal: ${DRAFT.headline}`);
    const shown = await a6g(["direction", "show", "1"], as("planner"));
    assert.match(shown.out, /Scope increase: Let a group book a class together/);
    assert.match(shown.out, /The direction today: "The app books one person into one class\."/);
    // The planner raises it (no council on this team), with what it would take.
    assert.match((await a6g(["direction", "raise", "1"], as("planner"))).out, /say which option you would take/);
    const raised = await a6g(["direction", "raise", "1", "--recommend", "(b) the smaller step: it tests groups for a cycle's cost"], as("planner"));
    assert.equal(raised.code, 0, raised.out);
    const asks = await get("1");
    assert.equal(asks.status, "question");
    assert.equal(asks.ask?.topic, "direction");
    assert.deepEqual(asks.ask?.options?.at(-1), "Keep going as now");
    assert.equal(proposalWaiting([asks])?.id, "1");
    // Its answer is its own, not a6g task answer's.
    await assert.rejects(answer(store(), "1", { who: OPERATOR, text: "yes" }), /is a direction proposal: answer it on its review page/);
    const accepted = await a6g(["direction", "answer", "1", "accept", "--wording", "The app books people into classes, alone or as a group."], as(null));
    assert.equal(accepted.code, 0, accepted.out);
    const yes = await get("1");
    assert.equal(yes.status, "approved");
    assert.equal(yes.proposal?.answer?.wording, "The app books people into classes, alone or as a group.");
    assert.equal(yes.notes.at(-1)?.kind, "answer");
    // The watchdog passes it on to the planner as one of the operator's decisions.
    assert.match(decisionsSince([yes], days(1))[0]?.what ?? "", /^question → approved: their answer took \(a\) Accepted\. The direction from now on/);
    // In force at once: the planner's context says it.
    assert.match(
      directionContext([yes], state()) ?? "",
      /The operator accepted #1 on .*it's in force now: the direction from now on is "The app books people into classes, alone or as a group\."/
    );
    // The factory writes it, in their words, and commits it on the integration branch.
    assert.equal(git(home, "rev-parse", "--abbrev-ref", "HEAD"), "a6g/next");
    // Merges that have waited longer don't keep the operator's words waiting: a second's work goes before them.
    const line = join(locksDir(home), "merge", "line");
    mkdirSync(line, { recursive: true });
    writeFileSync(join(line, `1-00000000000001-000000-${process.pid}-waiting`), "merge a6g/b1-x\n");
    const began = Date.now();
    const done = await a6g(["direction", "done", "1"], as("planner"));
    assert.equal(done.code, 0, done.out);
    assert.ok(Date.now() - began < 20_000, "it waited behind a merge");
    assert.match(done.out, /Written into \.a6g\/direction\.md \(in place of the words it quoted\)/);
    assert.match(
      readFileSync(join(home, ".a6g", "direction.md"), "utf8"),
      /## What it's for\n\nThe app books people into classes, alone or as a group\.\n/
    );
    assert.match(git(home, "log", "-1", "--format=%s"), /^Direction: amended by the operator \(#1, scope increase\)$/);
    const written = await get("1");
    assert.equal(written.status, "done");
    assert.ok(written.proposal?.written?.commit);
    assert.equal(directionContext([written], state()), null);
  });

  test("not now holds off the next; no says why; the smaller step needs one; only the operator answers", async () => {
    const { as, get, draftFile, store } = setup();
    await a6g(["direction", "ask"], as(null));
    await a6g(["direction", "draft", "1", "--file", draftFile], as("innovator"));
    await a6g(["direction", "raise", "1", "--recommend", "(c) keep going"], as("planner"));
    assert.match((await a6g(["direction", "answer", "1", "accept"], as("planner"))).out, /only the operator answers a direction proposal/);
    assert.match((await a6g(["direction", "answer", "1", "later", "--until", "900"], as(null))).out, /at most 365 days/);
    const later = await a6g(["direction", "answer", "1", "later", "--until", "30", "--reason", "Finish payments first."], as(null));
    assert.equal(later.code, 0, later.out);
    const held = await get("1");
    assert.equal(held.status, "rejected");
    assert.equal(held.proposal?.answer?.verdict, "later");
    assert.match(held.notes.at(-1)?.text ?? "", /^Not now: keep going as now\. No direction proposal before .*\. Finish payments first\.$/);
    assert.ok(heldUntil([held]));
    // A second, answered no, on a draft with no smaller step.
    const noSmaller = join(tmp("a6g-draft-"), "p.json");
    writeFileSync(noSmaller, JSON.stringify({ ...DRAFT, smaller: null }));
    await a6g(["direction", "ask"], as(null));
    await a6g(["direction", "draft", "2", "--file", noSmaller], as("innovator"));
    await a6g(["direction", "raise", "2", "--recommend", "(a) groups"], as("planner"));
    assert.match((await a6g(["direction", "answer", "2", "smaller"], as(null))).out, /#2 has no smaller step/);
    // What the operator read is what they answer.
    await assert.rejects(
      answerDirection(store(), "2", { who: OPERATOR, verdict: "no", seen: "2020-01-01T00:00:00.000Z" }),
      /changed #2's proposal since you read it/
    );
    assert.equal((await a6g(["direction", "answer", "2", "no", "--reason", "Groups aren't who it's for."], as(null))).code, 0);
    assert.equal((await get("2")).proposal?.answer?.verdict, "no");
    assert.match(
      (await a6g(["direction", "list"], as("planner"))).out,
      /#2 .* rejected: Scope increase: .* \(no\)\n#1 .* rejected: Scope increase: .* \(not now\)/
    );
  });

  test("the planner asks only when the agreement lets it and one is due", async () => {
    const { as, store } = setup();
    // Idle for a day: due.
    const run = (await a6g(["direction", "due"], as("planner"))).out;
    assert.match(run, /No direction pass is due \(direction proposals: on\)|No direction pass now/);
    const s = store();
    await s.controls.create(
      agreementControl("fixture", OPERATOR, { level: "balanced", topics: {}, notes: "", direction: { reviews: "asked", every: 3 } })
    );
    assert.match((await a6g(["direction", "ask"], as("planner"))).out, /only the operator asks for a direction pass/);
    const t = await askDirection(s, "fixture", { who: OPERATOR, state: state() });
    assert.equal(t.proposal?.trigger, "asked");
  });

  test("a council weighs it as it stands, on the topic that's the operator's, and only advises", async () => {
    const raw = baseTeam({
      board: "tasks",
      mode: "cycles",
      roles: { planner: {}, builder: {}, reviewer: {}, approver: {}, innovator: {}, councillor: {} },
    });
    const { as, get, draftFile } = setup(raw);
    await a6g(["direction", "ask"], as(null));
    assert.match((await a6g(["council", "open", "1"], as("planner"))).out, /no draft yet/);
    await a6g(["direction", "draft", "1", "--file", draftFile], as("innovator"));
    assert.match((await a6g(["direction", "raise", "1", "--recommend", "(a)"], as("planner"))).out, /this team has a council: open one on it/);
    assert.match((await a6g(["council", "open", "1", "--topic", "scope"], as("planner"))).out, /its topic is direction/);
    const opened = await a6g(["council", "open", "1"], as("planner"));
    assert.equal(opened.code, 0, opened.out);
    assert.match(opened.out, /5 seats for a direction question at high stakes/);
    assert.match(opened.out, /It advises \(direction is always the operator's/);
    const c = (await get("1")).council;
    assert.equal(c?.headline, DRAFT.headline);
    assert.deepEqual(
      c?.options.map((o) => o.text),
      directionOptions(draftFrom(DRAFT, "innovator") as never)
    );
  });

  test("a direction proposal is the operator's to answer at every level: at on-its-own its council still only advises", async () => {
    const raw = baseTeam({
      board: "tasks",
      mode: "cycles",
      roles: { planner: {}, builder: {}, reviewer: {}, approver: {}, innovator: {}, councillor: {} },
    });
    const { as, get, store, draftFile } = setup(raw);
    await store().controls.create(agreementControl("fixture", OPERATOR, { level: "on-its-own", topics: {}, notes: "" }));
    await a6g(["direction", "ask"], as(null));
    await a6g(["direction", "draft", "1", "--file", draftFile], as("innovator"));
    const opened = await a6g(["council", "open", "1"], as("planner"));
    assert.equal(opened.code, 0, opened.out);
    assert.match(opened.out, /It advises \(a direction proposal is the operator's to answer at every level \(Article 3\)/);
    const c = (await get("1")).council;
    assert.deepEqual([c?.settles, c?.released], [false, undefined]);
  });

  test("with no council either, a direction proposal isn't decided for the operator: the planner's record is refused, and raising it reaches them", async () => {
    const { as, get, store, draftFile } = setup();
    await store().controls.create(agreementControl("fixture", OPERATOR, { level: "on-its-own", topics: {}, notes: "" }));
    await a6g(["direction", "ask"], as(null));
    await a6g(["direction", "draft", "1", "--file", draftFile], as("innovator"));
    const RECORD = [
      "decision",
      "record",
      "Take the bigger scope?",
      "--decided",
      "Yes",
      "--because",
      "Groups asked",
      "--stakes",
      "high",
      "--confidence",
      "medium",
    ];
    const refused = await a6g([...RECORD, "--topic", "direction", "--undo", "go back", "--task", "1"], as("planner"));
    assert.equal(refused.code, 2);
    assert.match(refused.out, /#1 is a direction proposal, which the operator answers at every level: put it to them \(a6g direction raise 1/);
    assert.equal((await store().decisions.all()).length, 0);
    // A question about the direction that isn't a proposal is the team's at this level, flagged.
    assert.equal((await a6g([...RECORD, "--topic", "direction", "--undo", "go back"], as("planner"))).code, 0);
    assert.equal((await store().decisions.all())[0]?.route, "tell");
    // And the proposal still reaches them the way it always did.
    const raised = await a6g(["direction", "raise", "1", "--recommend", "(a) groups"], as("planner"));
    assert.equal(raised.code, 0, raised.out);
    assert.equal((await get("1")).status, "question");
  });
});
