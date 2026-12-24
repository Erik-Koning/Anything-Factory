// Whole journeys (lib/tasks/journey.ts): a record and what's missing from it, who reads it and who judges the finished
// thing, what makes a verdict due again, the order of work and its bets; and the commands from a journey's record to its
// close (a6g journey, a6g task score|structure|bet, a6g walk), with a walker using a real page.
import { a6g, baseTeam, commit, git, guardAsync, makeRepo, ROOT, tmp } from "./helpers.ts";
import { cell, read, ready, RECORD, SEATS, wholeRaw } from "./journey-record.ts";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { userInfo } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { type Benchmark, benchmarkProblems, scoreOf } from "../lib/benchmark.ts";
import { browserProblem } from "../lib/browser.ts";
import { statesUnproven } from "../lib/commands/e2e.ts";
import type { SuiteRecord } from "../lib/suite.ts";
import { loadTeam, normalize, type RawTeam } from "../lib/config.ts";
import { detect, draftTeam } from "../lib/detect.ts";
import { compile } from "../lib/prompts.ts";
import { describeQuality, quality } from "../lib/quality.ts";
import { walkRefusal } from "../lib/commands/journey.ts";
import { pace } from "../lib/pace.ts";
import { cantUndo, envHandedOn, ideasHeld, namesFrom, settingGaps, settingsRead, unreleased } from "../lib/release.ts";
import { fileStore } from "../lib/tasks/files.ts";
import {
  type JourneyRecord,
  type JourneyVerdict,
  type JourneyWhole,
  isWhole,
  mergeOf,
  newWhole,
  notReady,
  notWhole,
  outdated,
  panelOf,
  panelStands,
  recordFrom,
  recordGaps,
  seatsNext,
  seatsOf,
  settledShape,
  shapeOf,
  recordPart,
  recordText,
  shapeChange,
  verdictRefusal,
  walkerBrief,
} from "../lib/tasks/journey.ts";
import { cardKind, LEVEL_KINDS, queuedView, standingOf } from "../lib/tasks/graph.ts";
import { betsDue, claimRank, claimRefusal, isIdea, newTask, nextClaim, stageOf, type Task } from "../lib/tasks/model.ts";
import { steppedTo, summary, wholeContext } from "../lib/tasks/ops.ts";
import { update } from "../lib/tasks/store.ts";
import { settleTeamWaits } from "../lib/waits.ts";
import { numbering, sameTop, sawWords, type Walk } from "../lib/walk.ts";

process.env.PLAYWRIGHT_BROWSERS_PATH ??= join(userInfo().homedir, "Library", "Caches", "ms-playwright");
const noBrowser = browserProblem();

const problemsOf = (change: (r: Record<string, unknown>) => void, signIns?: string[]): string[] => {
  const raw = structuredClone(RECORD) as unknown as Record<string, unknown>;
  change(raw);
  const got = recordFrom(raw, signIns ? { signIns } : {});
  return "problems" in got ? got.problems : [];
};

let n = 100;
const task = (fields: Partial<Task> = {}): Task =>
  ({
    ...newTask({ team: "fixture", title: `Task ${++n}`, kind: "feature", status: "approved", by: "planner" }),
    id: String(n),
    version: 1,
    ...fields,
  }) as Task;
const journey = (whole: JourneyWhole = ready(), fields: Partial<Task> = {}) =>
  task({ id: "1", kind: "journey", title: "Give one thing", journey: whole, ...fields }) as Task & { journey: JourneyWhole };
// Task 2 as the pure tests merge it.
const TWO = `2@${"b".repeat(40)}`;
const verdict = (seat: string, covers: string[], fields: Partial<JourneyVerdict> = {}): JourneyVerdict => ({
  seat,
  verdict: "pass",
  did: "walked it from the first page to the last and read each screen",
  found: [],
  ...(seat === "tester" ? { tried: ["how-many", "again"] } : {}),
  sha: "a".repeat(40),
  covers,
  edition: 1,
  round: 1,
  at: "2026-12-02T00:00:00.000Z",
  ...fields,
});

describe("a journey's record", () => {
  test("a whole one has nothing missing", () => {
    assert.deepEqual(recordGaps(read()), []);
  });
  test("what's wrong is said all at once: ids, devices, sign-ins, strangers in a cell", () => {
    const said = problemsOf(
      (r) => {
        const people = r.people as Record<string, unknown>[];
        people[0] = { ...people[0], id: "The Donor", device: "watch", as: "admin" };
        r.extra = 1;
      },
      ["donor"]
    ).join("\n");
    assert.match(said, /people\[0\]\.id: a short name/);
    assert.match(said, /phone or desktop/);
    assert.match(said, /makes no sign-in "admin"/);
    assert.match(said, /extra: not one of/);
    assert.match(said, /nobody in people has that id/);
  });
  test("each kind of thing missing is named", () => {
    const missing = (change: (r: typeof RECORD) => void): string => recordGaps(read(change)).join("\n");
    assert.match(
      missing((r) => void delete (r.states[1]?.cells as Record<string, unknown>)["receiver"]),
      /given.*receiver|receiver.*given/
    );
    assert.match(
      missing((r) => void ((r.states[2]?.cells.donor as { sees: string }).sees = "n/a")),
      /refused/
    );
    assert.match(
      missing((r) => void (r.states = r.states.filter((s) => s.kind !== "end"))),
      /end/i
    );
    assert.match(
      missing((r) => void (r.states = r.states.filter((s) => s.kind !== "start"))),
      /start|begin/i
    );
    assert.match(
      missing((r) => void (r.needs.services[0] = { name: "payments", down: "nowhere" })),
      /payments/
    );
    assert.match(
      missing((r) => void (r.measure.where = "")),
      /measure/
    );
    const waiting = (next: string) => missing((r) => void ((r.states[0]?.cells.donor as { next: string }).next = next));
    assert.match(waiting("wait for the shop to answer"), /choosing: a dead end/);
    assert.equal(waiting("wait: the page moves on by itself within a minute"), "", "the product ends the wait, so nobody is stuck");
  });
  test("a person or state added or dropped after it was ready is a change; sharper words aren't", () => {
    const whole = settledShape(ready());
    assert.ok(whole.shape);
    assert.deepEqual(
      shapeChange(
        whole.shape,
        read((r) => void (r.goal = "Somebody gives one thing and both of them know"))
      ),
      []
    );
    assert.deepEqual(
      shapeChange(
        whole.shape,
        read((r) => void (r.states = r.states.filter((s) => s.id !== "refused")))
      ),
      ["state refused is gone"]
    );
    assert.match(
      shapeChange(
        whole.shape,
        read((r) => void Object.assign(r.states[0] as object, { noSpec: "too hard" }))
      ).join(),
      /choosing asks for no test any more/
    );
  });
  test("a walker's brief says who they are, and nothing of the states", () => {
    const said = walkerBrief(read().people[0] as JourneyRecord["people"][0], "http://localhost:3000");
    assert.match(said, /giving for the first time/);
    assert.match(said, /http:\/\/localhost:3000\//);
    assert.doesNotMatch(said, /refused|paydown|state|record/i);
  });
});

describe("whether a journey is ready, and who judges it", () => {
  test("no record, then nobody has read it, then a gap to settle, then ready", () => {
    assert.match(notReady(newWhole(SEATS)) ?? "", /no record yet/);
    assert.match(notReady(ready({ reads: [] })) ?? "", /read by the tester, the architect/);
    assert.match(
      notReady(ready({ gaps: [{ id: "g1", role: "tester", text: "a second click", edition: 1, at: "", state: "open" }] })) ?? "",
      /g1 \(tester\)/
    );
    assert.equal(notReady(ready()), null);
  });
  test("its features wait for that; its bugs don't, and work begun carries on", () => {
    const j = journey(newWhole(SEATS));
    const feature = task({ parent: "1", files: ["a.ts"] });
    assert.match(claimRefusal(feature, "builder", [j, feature], null) ?? "", /journey|record/);
    assert.equal(claimRefusal(task({ parent: "1", kind: "bug", severity: "major", files: ["b.ts"] }), "builder", [j], null), null);
    const done = journey();
    assert.equal(claimRefusal(feature, "builder", [done, feature], null), null);
  });
  test("a walker for each person who walks it, then each other seat once; walkers sit first", () => {
    assert.deepEqual(panelOf(ready()), ["walker:donor", "tester", "architect"]);
    const built = task({ id: "2", parent: "1", status: "done", sha: "b".repeat(40) });
    const all = [journey(), built];
    const stands = panelStands(all[0] as ReturnType<typeof journey>, all);
    assert.deepEqual(
      seatsNext(stands).map((s) => s.seat),
      ["walker:donor"]
    );
    const passed = journey(ready({ verdicts: [verdict("walker:donor", [TWO])] }));
    assert.deepEqual(
      seatsNext(panelStands(passed, [passed, built])).map((s) => s.seat),
      ["tester", "architect"]
    );
  });
  test("one more thing that varies sends the tester back, and nobody else; one dropped is a change to the journey", () => {
    const passed = panelOf(ready()).map((seat) => verdict(seat, [TWO]));
    const built = task({ id: "2", parent: "1", status: "done", sha: "b".repeat(40) });
    const more = read((r) => void r.varies.push({ id: "amount", what: "what it costs", values: ["the least", "the most"] }));
    const j = journey(ready({ record: more, verdicts: passed }));
    assert.deepEqual(
      panelStands(j, [j, built])
        .filter((s) => s.state !== "passed")
        .map((s) => `${s.seat}: ${s.why}`),
      ["tester: it hasn't tried what varies: amount"]
    );
    const shape = shapeOf(read());
    assert.deepEqual(shapeChange(shape, more), []);
    assert.deepEqual(shapeChange(shapeOf(more), read()), ["amount, which varies, is gone"]);
    const fewer = read((r) => void (r.varies = [r.varies[0] as (typeof RECORD.varies)[0], { id: "again", what: "which time", values: [] }]));
    assert.match(shapeChange(shape, fewer).join(), /again, which varies, is gone/);
    assert.match(recordGaps(fewer).join(), /again: two values or more/);
    assert.match(recordGaps(read((r) => void (r.varies = []))).join(), /varies: what differs from one time to the next/);
    assert.match(problemsOf((r) => void (r["varies"] = [{ id: "x", what: "y", values: "one" }])).join(), /varies x\.values: a list/);
    assert.deepEqual(recordFrom(JSON.parse(JSON.stringify(read()))), read(), "a record as it's kept can be saved again");
    assert.match(recordText(read()), /Varies:\n- how-many: how many are given: one \| five of the same\n/);
    assert.doesNotMatch(recordPart(read(), { person: "donor" }), /Varies|Services|Measure/);
  });
  test("later work makes due again only the seats it bears on; a fix, only the one who found it", () => {
    const covers = [TWO];
    const whole = ready({ verdicts: panelOf(ready()).map((seat) => verdict(seat, covers)) });
    const j = journey(whole, { status: "done" });
    const built = task({ id: "2", parent: "1", status: "done", sha: "b".repeat(40) });
    assert.equal(notWhole(j, [j, built]), null);
    const again = (t: Task): string[] =>
      panelStands(j, [j, built, t])
        .filter((s) => s.state !== "passed")
        .map((s) => s.seat);
    const merged = { parent: "1", status: "done" as const, sha: "c".repeat(40) };
    assert.deepEqual(again(task({ ...merged, kind: "feature" })), ["walker:donor", "tester", "architect"]);
    assert.deepEqual(again(task({ ...merged, kind: "chore" })), ["architect"]);
    assert.deepEqual(again(task({ ...merged, kind: "bug" })), []);
    assert.ok(outdated(j, [j, built, task({ ...merged, kind: "feature" })]));
    const bug = task({ id: "3", parent: "1", kind: "bug", severity: "major", status: "building" });
    const held = journey({ ...whole, verdicts: [...whole.verdicts, verdict("tester", covers, { verdict: "issues", found: ["3"], round: 2 })] });
    assert.equal(panelStands(held, [held, built, bug]).find((s) => s.seat === "tester")?.state, "issues");
    const fixed = { ...bug, status: "done" as const, sha: "d".repeat(40) };
    assert.deepEqual(
      panelStands(held, [held, built, fixed])
        .filter((s) => s.state === "again")
        .map((s) => s.seat),
      ["tester"]
    );
  });
  test("a verdict is refused without the merged work, evidence, a filed finding, or while its own finding is open", () => {
    const j = journey();
    const built = task({ id: "2", parent: "1", status: "done", sha: "b".repeat(40) });
    const minor = task({ id: "3", parent: "1", kind: "bug", severity: "minor", status: "triage", by: "tester" });
    const major = task({ id: "4", parent: "1", kind: "bug", severity: "major", status: "triage", by: "tester" });
    const said = {
      seat: "tester",
      verdict: "pass" as const,
      did: "put it in each state and read every word shown to each person",
      found: [],
      covers: [TWO],
      tried: ["how-many", "again"],
    };
    const why = (change: object, all: Task[] = [j, built]): string | null => verdictRefusal(j, all, { ...said, ...change });
    assert.equal(why({}), null);
    assert.match(why({}, [j]) ?? "", /nothing built/);
    assert.match(why({ covers: [] }) ?? "", /doesn't hold #2/);
    assert.match(why({ did: "looks good" }) ?? "", /say what you did/);
    assert.match(why({ seat: "walker:receiver" }) ?? "", /no walker:receiver/);
    assert.match(why({ verdict: "issues", found: ["9"] }) ?? "", /no task 9/);
    assert.match(why({ verdict: "issues", found: ["3"] }, [j, built, minor]) ?? "", /blocker or a major/);
    assert.equal(why({ verdict: "issues", found: ["4"] }, [j, built, major]), null);
    assert.match(why({}, [j, built, major]) ?? "", /can't pass it while/);
    assert.match(why({ tried: ["how-many"] }) ?? "", /try each value of what varies.*--tried how-many,again \(not yet: again\)/);
    assert.match(why({ tried: ["how-many", "colour"] }) ?? "", /nothing called colour varies/);
    assert.equal(why({ seat: "architect", tried: [] }), null, "it's the tester's to try");
    assert.equal(why({ verdict: "issues", found: ["4"], tried: [] }, [j, built, major]), null, "what holds it can be said at once");
  });
});

describe("what a verdict stands on", () => {
  const built = task({ id: "2", parent: "1", status: "done", sha: "b".repeat(40) });
  const whole = ready({ verdicts: panelOf(ready()).map((seat) => verdict(seat, [TWO])) });
  const said = { verdict: "pass" as const, did: "chose one thing, paid for it and read what each screen said", found: [], covers: [TWO] };

  test("a task built again is new to everyone who passed it as it was", () => {
    assert.equal(mergeOf(built), TWO);
    const again = { ...built, sha: "c".repeat(40) };
    const done = journey(whole, { status: "done" });
    assert.equal(outdated(done, [done, built]), false);
    assert.equal(outdated(done, [done, again]), true);
    assert.match(verdictRefusal(journey(), [journey(), again], { ...said, seat: "architect" }) ?? "", /doesn't hold #2/);
  });
  test("a pass is for the whole of it, so none while a feature is still to be built", () => {
    const next = task({ id: "5", parent: "1", kind: "feature", status: "approved" });
    assert.match(verdictRefusal(journey(), [journey(), built, next], { ...said, seat: "architect" }) ?? "", /#5 is still to be built/);
    const chore = { ...next, kind: "chore" as const };
    assert.equal(verdictRefusal(journey(), [journey(), built, chore], { ...said, seat: "architect" }), null);
  });
  test("one walker's finding is that walker's to hold; one nobody has named holds them all", () => {
    const bug = task({ id: "6", parent: "1", kind: "bug", severity: "major", status: "approved", by: "walker" });
    const two = read((r) => void ((r.people[1] as { walks?: boolean }).walks = true));
    const j = (verdicts: JourneyVerdict[]) => journey(ready({ record: two, verdicts }));
    const pass = (whose: ReturnType<typeof j>) => verdictRefusal(whose, [whose, built, bug], { ...said, seat: "walker:receiver" });
    assert.match(pass(j([])) ?? "", /can't pass it while what you found is open: #6/);
    assert.equal(pass(j([verdict("walker:donor", [TWO], { verdict: "issues", found: ["6"] })])), null);
    assert.match(pass(j([verdict("walker:receiver", [TWO], { verdict: "issues", found: ["6"] })])) ?? "", /#6/);
  });
  test("issues names something that's still open", () => {
    const fixed = task({ id: "4", parent: "1", kind: "bug", severity: "major", status: "done", sha: "d".repeat(40), by: "tester" });
    const covers = [TWO, mergeOf(fixed)];
    assert.match(
      verdictRefusal(journey(), [journey(), built, fixed], { ...said, seat: "tester", verdict: "issues", found: ["4"], covers }) ?? "",
      /still open/
    );
  });
  test("a walk from before the journey changed, or before the walker's last word, backs nothing new", () => {
    const steps = ["What's needed", "Order 71 is placed"].map((text) => ({ did: "", text }));
    const walk = { id: "1", startedAt: "2026-12-02T00:00:00.000Z", steps } as unknown as Walk;
    const why = (more: object) => walkRefusal(walk, { verdict: "pass", saw: "Order 71 is placed", journey: "1", person: "donor", ...more });
    assert.match(why({ since: "2026-12-03T00:00:00.000Z" }) ?? "", /walk 1 is from before this changed/);
    assert.match(why({ last: "2026-12-03T00:00:00.000Z" }) ?? "", /from before your last word/);
    assert.equal(why({ since: "2026-12-01T00:00:00.000Z", last: "2026-12-01T00:00:00.000Z" }), null);
  });
});

describe("a team that changes its settings", () => {
  const on = { seats: SEATS, architect: true };
  test("turned off, journeys hold nothing and keep their record; turned on again, they pick it up", () => {
    const j = journey(newWhole(SEATS));
    const feature = task({ parent: "1", files: ["a.ts"] });
    const off = steppedTo(j, { seats: null, architect: false });
    assert.equal(isWhole(off), false);
    assert.equal(claimRefusal(feature, "builder", [off, feature], null), null);
    assert.equal(steppedTo(off, { seats: null, architect: false }), off, "said once");
    const back = steppedTo(off, on);
    assert.ok(isWhole(back));
    assert.match(claimRefusal(feature, "builder", [back, feature], null) ?? "", /waits for journey 1/);
  });
  test("a role gone leaves no empty seat, nor a note nobody can write; a finished journey keeps the panel that passed it", () => {
    const j = journey(ready({ reads: [{ role: "tester", edition: 1, at: "", checked: "every state", gaps: [] }] }));
    assert.match(notReady(j.journey) ?? "", /architect/);
    const without = steppedTo(j, { seats: ["walker", "tester"], architect: false });
    assert.equal(notReady(without.journey as JourneyWhole), null);
    const wanted = task({ structure: { state: "wanted", by: "planner", at: "" } });
    assert.equal(steppedTo(wanted, on), wanted);
    assert.equal(steppedTo(wanted, { seats: ["walker"], architect: false }).structure, null);
    const done = journey(ready(), { status: "done" });
    assert.equal(steppedTo(done, { seats: [...SEATS, "business-lead"], architect: true }), done);
  });
  test("the graph says what held work waits for, and doesn't offer it next", () => {
    const j = journey(newWhole(SEATS));
    const held = task({ id: "7", parent: "1", kind: "feature", priority: 9 });
    const free = task({ id: "8", kind: "feature", priority: 1 });
    const noted = task({ id: "9", kind: "feature", structure: { state: "wanted", by: "planner", at: "" } });
    const all = [j, held, free, noted];
    const byId = new Map(all.map((t) => [t.id, t]));
    assert.equal(standingOf(held, byId), "waits for journey #1's record");
    assert.equal(standingOf(noted, byId), "waits for the architect's note");
    assert.equal(standingOf(free, byId), "ready to build");
    assert.equal(cardKind(held, byId), LEVEL_KINDS.waiting);
    assert.notEqual(cardKind(free, byId), LEVEL_KINDS.waiting);
    assert.equal(queuedView(all).next, "8");
  });
});

describe("the order of work, and bets", () => {
  test("what people asked for goes before the rest, and new ideas last, only where journeys are whole", () => {
    const idea = task({ id: "20", by: "innovator", priority: 99 });
    const asked = task({ id: "21", request: "r1", priority: 10 });
    const rest = task({ id: "22", priority: 50 });
    const order = (all: Task[]): string[] => [idea, asked, rest].sort(claimRank(all)).map((t) => t.id);
    assert.deepEqual(order([idea, asked, rest]), ["20", "22", "21"]);
    assert.deepEqual(order([idea, asked, rest, journey(ready(), { id: "30" })]), ["21", "22", "20"]);
    assert.ok(isIdea(idea) && !isIdea(asked) && !isIdea(rest));
    const extends_ = task({ by: "innovator", parent: "30" });
    assert.equal(stageOf(extends_, [extends_, task({ parent: "30", status: "done", sha: "e".repeat(40) })]), 1);
  });
  test("a bet comes due on its day, once it's built, until it's settled", () => {
    const bet = { measure: "gifts finished", goal: "half of them", until: "2026-12-10" };
    const built = task({ status: "done", sha: "f".repeat(40), bet });
    assert.deepEqual(betsDue([built], "2026-12-09"), []);
    assert.deepEqual(
      betsDue([built], "2026-12-10").map((t) => t.id),
      [built.id]
    );
    assert.deepEqual(betsDue([{ ...built, status: "building" }], "2026-12-20"), []);
    assert.deepEqual(betsDue([{ ...built, bet: { ...bet, outcome: { result: "kept", said: "61%", by: "planner", at: "" } } }], "2026-12-20"), []);
  });
  test("one the planner calls a bet is a new idea; what isn't in front of people yet can't be read", () => {
    const bet = { measure: "gifts finished", goal: "half of them", until: "2026-12-10" };
    assert.ok(isIdea(task({ bet })));
    assert.ok(!isIdea(task({ bet, request: "r1" })), "somebody asked for it");
    const built = task({ id: "2", status: "done", sha: "f".repeat(40), bet });
    assert.match(wholeContext([built], SEATS, "2026-12-10").join("\n"), /day has come.*#2/);
    const early = wholeContext([built], SEATS, "2026-12-10", new Set(["2"])).join("\n");
    assert.match(early, /before anybody has them \(merged, not promoted\): #2\. Move the day/);
    assert.equal(early.match(/#2/g)?.length, 1, "asked once, not both ways");
  });
  test("ideas held for a release are passed over, and the rest is claimed and paced", () => {
    const idea = task({ id: "20", by: "innovator", priority: 99, files: ["i.ts"] });
    const fix = task({ id: "21", kind: "bug", severity: "minor", priority: 1, files: ["f.ts"] });
    const skip = (t: Task): boolean => isIdea(t);
    assert.equal(nextClaim([idea, fix], "builder")?.id, "20");
    assert.equal(nextClaim([idea, fix], "builder", undefined, null, skip)?.id, "21");
    const starts = pace({ all: [idea, fix], days: [], spend: null, limits: null, running: { builder: 0 }, slots: { builder: 2 }, skip }).starts;
    assert.deepEqual(
      starts.map((s) => s.id),
      ["21"]
    );
  });
  test("a journey its panel has passed is the planner's to close", () => {
    const built = task({ id: "2", parent: "1", status: "done", sha: "b".repeat(40) });
    const passed = journey(ready({ verdicts: panelOf(ready()).map((seat) => verdict(seat, [TWO])) }));
    assert.match(wholeContext([passed, built], SEATS, "2026-12-10").join("\n"), /Passed by the whole of their panel, and yours to close.*#1/);
    assert.doesNotMatch(wholeContext([journey(), built], SEATS, "2026-12-10").join("\n"), /yours to close/);
  });
  test("the planner's context says what's next, and holds new ideas while a journey is unfinished", () => {
    const j = journey(ready({ reads: [] }));
    assert.match(wholeContext([j], SEATS, "2026-12-10").join("\n"), /Records to be read.*#1 by the tester, architect/);
    const built = task({ id: "2", parent: "1", status: "done", sha: "b".repeat(40) });
    assert.match(wholeContext([journey(), built], SEATS, "2026-12-10").join("\n"), /Panels to sit.*#1 walker as donor/);
    const wanted = task({ id: "5", structure: { state: "wanted", by: "planner", at: "" } });
    assert.match(wholeContext([wanted], SEATS, "2026-12-10").join("\n"), /architect's note.*#5/);
    assert.match(claimRefusal(wanted, "builder", [wanted], null) ?? "", /architect/);
    const ideas = { min: 5, running: 0, budgetBound: false, lastPass: null };
    assert.match(summary([j], { approval: "proposals", ideas, seats: SEATS }), /start no innovation pass/);
    assert.match(summary([j], { approval: "proposals", ideas }), /start the innovator/);
  });
});

describe("releases and the benchmark", () => {
  test("names are kept, a value never", () => {
    assert.deepEqual(namesFrom("# prod\nAPI_KEY\n- MAIL_FROM\n\n").names, ["API_KEY", "MAIL_FROM"]);
    assert.equal(namesFrom("API_KEY=sk-123\nMAIL_FROM").refused, 1);
  });
  test("settings the shipped code reads, with their place, and which have a default", () => {
    const home = makeRepo(baseTeam(), {
      "src/mail.ts": 'const a = process.env.MAIL_FROM;\nconst b = process.env.MAIL_NAME ?? "Us";\n// process.env.OLD\n',
      "src/mail.test.ts": "process.env.ONLY_TESTS;\n",
      "app/pay.py": 'os.environ["PAY_KEY"]\n',
    });
    const reads = settingsRead(home);
    assert.deepEqual(
      reads.map((r) => [r.name, r.hasDefault]),
      [
        ["MAIL_FROM", false],
        ["MAIL_NAME", true],
        ["PAY_KEY", false],
      ]
    );
    assert.deepEqual(reads[0]?.at, ["src/mail.ts:1"]);
    const gaps = settingGaps(reads, ["PAY_KEY"], [{ id: "1", record: read() }]);
    assert.deepEqual(
      gaps.map((g) => g.name),
      ["GIFT_EMAIL", "MAIL_FROM", "MAIL_NAME"]
    );
    assert.equal(gaps[0]?.without, "nobody is told a gift was made");
  });
  test("settings taken apart from the environment are read, and one that hands it all on is named", () => {
    const home = makeRepo(baseTeam(), {
      "src/env.ts": 'const { MAIL_FROM, PAY_KEY: key, // the card\'s\n  REGION = "ca" } = process.env;\nexport { MAIL_FROM, key, REGION };\n',
      "src/schema.ts": "export const env = schema.parse(process.env);\n",
      "src/one.ts": "export const debug = isOn(process.env.DEBUG_MAIL);\n",
      "src/env.test.ts": "const { ONLY_TESTS } = process.env;\n",
    });
    assert.deepEqual(
      settingsRead(home).map((r) => [r.name, r.hasDefault]),
      [
        ["DEBUG_MAIL", false],
        ["MAIL_FROM", false],
        ["PAY_KEY", false],
        ["REGION", true],
      ]
    );
    assert.deepEqual(envHandedOn(home), ["src/schema.ts:1"]);
  });
  test("a promotion squashed into one commit is a promotion, and only ideas that begin something are held", () => {
    const home = makeRepo(wholeRaw({ base: "main", release: { maxTasks: 1 } }));
    const team = loadTeam(home);
    const one = task({ id: "2", parent: "1", status: "done", sha: commit(home, { "src/pay.ts": "export const pay = 1;\n" }) });
    const waits = (all: Task[]): string[] | undefined => unreleased(home, team, all)?.tasks.map((t) => t.id);
    assert.deepEqual(waits([one]), ["2"]);
    git(home, "checkout", "-q", "main");
    git(home, "merge", "-q", "--squash", "a6g/next");
    git(home, "commit", "-q", "-m", "Release");
    git(home, "checkout", "-q", "a6g/next");
    assert.deepEqual(waits([one]), []);
    const two = task({ id: "3", parent: "1", status: "done", sha: commit(home, { "src/pay.ts": "export const pay = 2;\n" }) });
    assert.deepEqual(waits([one, two]), ["3"]);
    const fresh = task({ id: "20", by: "innovator" });
    const inside = task({ id: "21", by: "innovator", parent: "1" });
    const held = ideasHeld(home, team, [journey(), one, two, fresh, inside]);
    assert.deepEqual([held?.waiting, held?.most, held?.holds(fresh), held?.holds(inside)], [1, 1, true, false]);
  });
  test("changes to stored data that a revert wouldn't restore, only where a database is changed", () => {
    const diff = (file: string, line: string): string => `+++ b/${file}\n+${line}\n`;
    assert.equal(cantUndo(diff("db/migrations/004.sql", "ALTER TABLE gifts DROP COLUMN note;")).length, 1);
    assert.equal(cantUndo(diff("db/migrations/004.sql", "ALTER TABLE gifts RENAME COLUMN a TO b;")).length, 1);
    assert.equal(cantUndo(diff("db/migrations/004.sql", "ALTER TABLE gifts ADD COLUMN note text;")).length, 0);
    assert.equal(cantUndo(diff("db/migrations/004.down.sql", "DROP TABLE gifts;")).length, 0);
    assert.equal(cantUndo(diff("src/page.tsx", "Drop table reservations here")).length, 0);
  });
  test("a benchmark counts only what was there, and refuses a match that wasn't", () => {
    const b: Benchmark = {
      version: "abc",
      scope: "one journey",
      defects: [
        { id: "a", what: "x", severity: "major", there: "src/a.ts:1" },
        { id: "b", what: "y", there: "src/b.ts:1" },
        { id: "c", what: "z", there: false },
      ],
      findings: [
        { id: "f1", seat: "tester", what: "x", matches: ["a"] },
        { id: "f2", seat: "tester", what: "q", real: true },
        { id: "f3", seat: "walker:donor", what: "w", real: false },
      ],
    };
    assert.deepEqual(benchmarkProblems(b), []);
    const s = scoreOf(b);
    assert.deepEqual([s.there, s.later, s.found, s.missed, s.share, s.fresh, s.wrong], [2, 1, ["a"], ["b"], 0.5, 1, 1]);
    assert.match(benchmarkProblems({ ...b, findings: [{ id: "f", seat: "t", what: "", matches: ["c"] }] }).join(), /wasn't in this version/);
  });
});

// --- The setting, the rules and the guard ---------------------------------------------------------------------------

describe("a team whose journeys are whole", () => {
  test("off unless it says so, and the walker's rules hold nothing the team knows", () => {
    assert.equal(normalize(baseTeam(), "/x").team.journeys.whole, false);
    const home = makeRepo(wholeRaw({ title: "Gift shop" }), {
      ".a6g/direction.md": "# Direction\n\nGive things to people.\n",
      ".a6g/decisions.md": "# Decisions\n\n- 2026-12-01: cards only\n",
      "CLAUDE.md": "# Built with a queue\n",
    });
    const team = loadTeam(home);
    const walker = compile(team, "walker");
    for (const secret of [/Give things/, /cards only/, /CLAUDE\.md/, /Gift shop/, /a6g journey show/, /record\*\*/, /a6g task show/])
      assert.doesNotMatch(walker, secret);
    assert.match(walker, /a6g walk start/);
    assert.match(compile(team, "planner"), /## Whole journeys[\s\S]*Every feature belongs to a journey/);
    assert.match(compile(team, "tester"), /@state-/);
    const plain = makeRepo(baseTeam({ board: "tasks" }));
    assert.doesNotMatch(compile(loadTeam(plain), "planner"), /## Whole journeys|a6g journey record/);
  });

  test("the guard: a walker walks and files; it can't open the code, the plan, the graph, git or another tool", async () => {
    const home = makeRepo(wholeRaw());
    const walks = join(home, ".a6g/run/state/walks");
    const cases: [string, Record<string, unknown>, "allow" | "refuse"][] = [
      ["Bash", { command: "a6g walk start 1 --as donor" }, "allow"],
      ["Bash", { command: "a6g walk 3 type 2 'a gift for $5 > nothing'" }, "allow"],
      ["Bash", { command: 'a6g task add "It said \\$40.00" --kind bug --sev major --parent 1 --body "x"' }, "allow"],
      ["Bash", { command: 'a6g task add "It said $40.00" --kind bug --sev major --parent 1 --body "x"' }, "refuse"],
      ["Bash", { command: "echo *" }, "refuse"],
      ["Bash", { command: "a6g walk 3 type 2 *" }, "refuse"],
      ["Bash", { command: "date +%H:%M" }, "allow"],
      ["Bash", { command: "date -f README.md" }, "refuse"],
      ["Bash", { command: "a6g walk --errors show 1" }, "refuse"],
      ["Read", { file_path: `${home}-run/prompts/walker.md` }, "allow"],
      ["Read", { file_path: `${home}-run/prompts/tester.md` }, "refuse"],
      ["Bash", { command: 'a6g task add "It said paid" --kind bug --sev major --parent 1 --body "x"' }, "allow"],
      ["Bash", { command: 'a6g journey verdict 1 pass --as donor --did "x" --saw "y"' }, "allow"],
      ["Bash", { command: "a6g journey show 1" }, "refuse"],
      ["Bash", { command: "a6g walk show 2" }, "refuse"],
      ["Bash", { command: "a6g task show 1" }, "refuse"],
      ["Bash", { command: "A6G_ROLE=tester a6g journey show 1" }, "refuse"],
      ["Bash", { command: "cat src/app.ts" }, "refuse"],
      ["Bash", { command: "git log" }, "refuse"],
      ["Bash", { command: 'a6g walk 3 type 2 "$(cat src/app.ts)"' }, "refuse"],
      ["Bash", { command: 'echo "$(< src/app.ts)"' }, "refuse"],
      ["Bash", { command: "a6g task add x --body-file src/app.ts" }, "refuse"],
      ["Bash", { command: "curl http://localhost:3000/api" }, "refuse"],
      ["Read", { file_path: join(walks, "3", "004.jpg") }, "allow"],
      ["Read", { file_path: join(walks, "3", "walk.json") }, "refuse"],
      ["Read", { file_path: join(home, "src/app.ts") }, "refuse"],
      ["Grep", { pattern: "gift" }, "refuse"],
      ["Write", { file_path: "/tmp/x" }, "refuse"],
      ["WebSearch", { query: "gift" }, "refuse"],
    ];
    const got = await Promise.all(cases.map(([tool, input]) => guardAsync(home, "walker", tool, input)));
    for (const [i, [tool, input, want]] of cases.entries()) assert.equal(got[i]?.outcome, want, `${tool} ${JSON.stringify(input)}: ${got[i]?.said}`);
    for (const [role, command, want] of [
      ["tester", "a6g journey record 1 --file r.json", "refuse"],
      ["planner", "a6g journey record 1 --file r.json", "allow"],
      ["builder", 'a6g task structure 1 --note "x"', "refuse"],
      ["planner", "a6g release settings --file n.txt", "refuse"],
      ["planner", "a6g release status", "allow"],
    ] as const)
      assert.equal((await guardAsync(home, role, "Bash", { command })).outcome, want, `${role}: ${command}`);
  });
});

// --- From a record to its close ---------------------------------------------------------------------------------------

// What a walker once couldn't see, or was stopped by: totals in wrappers with no box, a step ticked by a drawing, a link
// that opens a tab, and one that leaves the app from a frame, as mail readers show messages.
// A list that changes under whoever reads it, with a button nobody should press by mistake.
const QUEUE = `<h1>Waiting</h1><ul>${["Ana", "Bo"].map((who) => `<li>${who}'s gift <button onclick="this.closest('li').remove()">End it</button></li>`).join("")}</ul>
  <button id=x onclick="setTimeout(()=>{x.textContent='Pause everything'},2500)">Look closer</button>`;
const SLIP = `<h1>Your slip</h1>
  <dl style="display:grid"><div style="display:contents"><dt>Total</dt><dd>101.63 CAD</dd></div><div style="display:none"><dt>Secret</dt></div></dl>
  <ol><li><div><svg aria-label="done" width=9 height=9></svg> Asked for</div></li><li aria-current="step"><div>Waiting for a yes</div></li></ol>
  <ul><li><a href="/pay" target="_blank">Pay in a new tab</a></li></ul>
  <p><a href="https://charity.example/" target="_blank">The register</a></p>
  <iframe srcdoc="<a href='/' target='_blank'>Open the app</a>" width=300 height=60></iframe>`;

describe("the commands, from a journey's record to its close", { skip: noBrowser ?? false }, () => {
  let app: Server;
  let base = "";
  before(async () => {
    const page = (title: string, body: string): string => `<!doctype html><meta name=viewport content=width=device-width><title>${title}</title>${body}`;
    // As apps change pages now: the screen stays as it was until an answer comes, which takes a moment.
    const inPlace = "event.preventDefault();fetch('/pay?late').then(r=>r.text()).then(t=>{history.pushState(0,'','/pay');document.body.innerHTML=t})";
    app = createServer((request, response) => {
      const at = new URL(request.url ?? "/", "http://x").pathname;
      const html =
        at === "/"
          ? page("Give", `<h1>What's needed</h1><a href='/pay' onclick="${inPlace}">Give socks</a>`)
          : at === "/pay"
            ? page("Pay", "<h1>Pay</h1><form action='/done'><label>Name <input name=n required></label><button>Pay $4</button></form>")
            : at === "/slip"
              ? page("Slip", SLIP)
              : at === "/queue"
                ? page("Queue", QUEUE)
                : page("Done", "<h1>Thank you</h1><p>Order 71 is placed.</p>");
      const answer = (): void => void response.writeHead(200, { "content-type": "text/html" }).end(html);
      if (request.url?.includes("late")) setTimeout(answer, 1_200);
      else answer();
    });
    await new Promise<void>((done) => app.listen(0, "127.0.0.1", done));
    base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
  });
  after(() => void app.close());

  test("a walk reads what a person sees, and follows a link into a new tab and back", async () => {
    const home = makeRepo(wholeRaw({ pages: { routes: [{ id: "home", path: "/" }], appUrl: base } as never }));
    const store = fileStore(`${home}-run`, "fixture");
    const as = { cwd: home, env: { A6G_HOME_DIR: home, A6G_TEAM: "fixture", A6G_ROLE: "walker", A6G_RUN: `${home}-run` } };
    await a6g(["task", "add", "Give one thing", "--kind", "journey"], { ...as, env: { ...as.env, A6G_ROLE: "planner" } });
    await update(store.tasks, "1", (t) => ({ ...t, journey: ready() }));
    const walk = async (...args: string[]): Promise<string> => (await a6g(["walk", ...args], as)).out;
    assert.match(await walk("start", "1", "--as", "donor"), /What's needed/);
    const slip = await walk("1", "open", "/slip");
    assert.match(slip, /Total\n101\.63 CAD/);
    assert.doesNotMatch(slip, /Secret/);
    const at = (screen: string, words: string): string => new RegExp(`\\[(\\d+)\\] \\w+ "${words}"`).exec(screen)?.[1] ?? `nothing called ${words}`;
    assert.match(slip, /- \(picture: done\) Asked for\n- \(current\) Waiting for a yes\n- \[\d+\] link "Pay in a new tab"/);
    assert.match(await walk("1", "press", at(slip, "Pay in a new tab")), /opened in a new tab[\s\S]*# Pay/);
    assert.match(await walk("1", "back"), /closed the tab[\s\S]*Your slip/);
    const out = await walk("1", "press", at(slip, "The register"));
    assert.match(
      out,
      /leads out of the app, to https:\/\/charity\.example[\s\S]*Slip\n\n\(the screen says what it said before/,
      "a tab that leads out is closed again"
    );
    assert.doesNotMatch(out, /opened in a new tab/);
    assert.match(await walk("1", "press", at(slip, "Open the app")), /opened in a new tab[\s\S]*What's needed/, "from a frame, as in a message");
    await walk("1", "back");
    assert.match(await walk("1", "press", at(slip, "Pay in a new tab"), "--cancel"), /asked nothing/);

    // An old number is the control it was, or nothing: never what stands in its place now.
    const queue = await walk("1", "open", "/queue");
    const [ana, bo] = [...queue.matchAll(/\[(\d+)\] button "End it"/g)].map((m) => m[1] as string);
    const after = await walk("1", "press", ana as string);
    assert.doesNotMatch(after, /Ana/);
    assert.match(after, new RegExp(`\\[${bo}\\] button "End it"`), "Bo's keeps its number");
    assert.match(await walk("1", "press", ana as string), /there's no \[\d+\] on this screen now/);
    const closer = at(queue, "Look closer");
    await walk("1", "press", closer);
    await new Promise((later) => setTimeout(later, 2_600));
    assert.match(await walk("1", "press", closer), /the page has moved on since you read it/, "it says Pause everything by now");
    await walk("1", "stop");
  });

  test("a journey is recorded, read, built, walked, judged and closed, and refused at each step it should be", async () => {
    // With no suite of its own here, it closes on its panel (harness.journeys "optional").
    const home = makeRepo(wholeRaw({ pages: { routes: [{ id: "home", path: "/" }], appUrl: base } as never, harness: { journeys: "optional" } }));
    const run = tmp("a6g-run-");
    const as = (role: string | null) => ({
      cwd: home,
      env: role ? { A6G_HOME_DIR: home, A6G_TEAM: "fixture", A6G_ROLE: role, A6G_RUN: run } : { A6G_RUN: run },
    });
    const store = fileStore(run, "fixture");
    const says = async (role: string | null, args: string[], want: RegExp, code?: number): Promise<string> => {
      const got = await a6g(args, as(role));
      assert.match(got.out, want, `${role}: a6g ${args.join(" ")}`);
      if (code !== undefined) assert.equal(got.code, code, got.out);
      return got.out;
    };
    const file = join(tmp("a6g-record-"), "record.json");
    const saveRecord = (change: (r: typeof RECORD) => void = () => {}): void => {
      const raw = structuredClone(RECORD);
      change(raw);
      writeFileSync(file, JSON.stringify(raw));
    };

    await says("planner", ["task", "add", "Give one thing", "--kind", "journey"], /keeps a record/, 0);
    await says("planner", ["task", "add", "Choose and pay", "--kind", "feature", "--files", "src/pay.ts"], /task 2 added/, 0);
    const score = [
      "task",
      "score",
      "2",
      "--pain",
      "3",
      "--reach",
      "2",
      "--revenue",
      "0",
      "--wow",
      "1",
      "--distribution",
      "0",
      "--leverage",
      "1",
      "--urgency",
      "1",
      "--risk",
      "1",
      "--confidence",
      "hunch",
      "--size",
      "M",
      "--why",
      "the way in",
      "--asked",
      "donors",
      "--simplify",
      "none",
      "--simplest",
      "one page",
      "--headline",
      "Let people give one thing?",
    ];
    await says("planner", score, /which journey is this part of/, 2);
    await says("planner", ["task", "edit", "2", "--parent", "1"], /./, 0);
    const scored = await a6g(score, as("planner"));
    assert.equal(scored.code, 0, scored.out);
    await update(store.tasks, "2", (t) => ({ ...t, status: "approved" as const }));
    const claimable = (): Promise<{ out: string }> => a6g(["task", "list", "--claimable"], as("builder"));
    assert.match((await claimable()).out, /no tasks/);

    // The record: the planner's, complete before anyone reads it.
    saveRecord((r) => void ((r.states[1]?.cells.donor as { next: string }).next = "tbd"));
    await says("tester", ["journey", "record", "1", "--file", file], /is the planner's/, 2);
    await says("planner", ["journey", "record", "1", "--file", file], /1 thing is missing/, 0);
    await says("tester", ["journey", "read", "1", "--nothing", "every state and person"], /isn't complete yet/, 2);
    saveRecord();
    await says("planner", ["journey", "record", "1", "--file", file], /complete.*waits to be read/, 0);
    await says("walker", ["journey", "show", "1"], /told only who it is/, 2);
    const part = await a6g(["journey", "show", "1", "--as", "receiver", "--state", "given"], as("tester"));
    assert.match(part.out, /- given \(end\).*\n\s+receiver: sees/);
    assert.doesNotMatch(part.out, /donor:|choosing|Measure:/, "only what was asked for");
    await says("tester", ["journey", "show", "1", "--state", "nowhere"], /no state nowhere in its record \(choosing, given/, 2);
    await says("tester", ["journey", "help", "read"], /^usage: a6g journey\n {2}read <id>.*\n {6}\(each member with a seat, once\).*\n$/, 0);
    await says("builder", ["journey", "read", "1", "--nothing", "every state and person"], /those with a seat/, 2);
    await says("architect", ["journey", "read", "1", "--nothing", "nothing like it is here yet"], /nothing missing/, 0);
    await says("tester", ["journey", "read", "1", "--gap", "a second press of Pay, for the donor, once it's given"], /g1/, 0);
    assert.match((await claimable()).out, /no tasks/);
    await says("planner", ["journey", "settle", "1", "g1", "left"], /say why/, 2);
    await says("planner", ["journey", "settle", "1", "g1", "taken"], /record hasn't changed since g1 was added/, 2);
    await says("planner", ["journey", "settle", "1", "g1", "left", "--why", "the button goes grey"], /It's ready/, 0);
    assert.match((await claimable()).out, /#2/);

    // Dropping a state now is a change of the journey, however it's reached.
    saveRecord((r) => void (r.states = r.states.filter((s) => s.id !== "refused")));
    await says("planner", ["journey", "record", "1", "--file", file], /state refused is gone.*--why/s, 2);

    // Built and merged; not whole.
    const sha = commit(home, { "src/pay.ts": "export const pay = 4;\n" });
    await says("walker", ["journey", "verdict", "1", "pass", "--as", "donor", "--did", "x"], /can't be judged yet/, 2);
    await update(store.tasks, "2", (t) => ({ ...t, status: "done" as const, sha }));
    await says("planner", ["task", "status", "1", "done"], /waits for 3 of its panel/, 2);

    // The walker, on a phone.
    const did = "chose socks from the list, put in a name, paid, and read the order's number";
    await says("walker", ["walk", "start", "1", "--as", "receiver"], /--as: one of donor/, 2);
    const first = await says(
      "walker",
      ["walk", "start", "1", "--as", "donor"],
      /This is walk 1[\s\S]*giving for the first time[\s\S]*\[1\] link "Give socks"/,
      0
    );
    assert.doesNotMatch(first, /refused|paydown/);
    await says("walker", ["walk", "1", "press", "1"], /# Pay[\s\S]*\[2\] field "Name"/, 0);
    await says("tester", ["walk", "1", "see"], /is the walker's/, 2);
    await says("walker", ["journey", "verdict", "1", "pass", "--as", "donor", "--did", did, "--saw", "Order 71 is placed"], /wasn't on any screen/, 2);
    await says("walker", ["walk", "1", "type", "2", "Sam Example"], /= "Sam Example"/, 0);
    await says("walker", ["walk", "1", "press", "[3]"], /Order 71 is placed/, 0);
    await says("walker", ["walk", "1", "stop"], /4 steps recorded/, 0);
    await says("walker", ["walk", "1", "see"], /walk 1 is over/, 1);
    await says("tester", ["walk", "show", "1"], /pressed \[3\] "Pay \$4" → \/done/, 0);
    await says("walker", ["journey", "verdict", "1", "pass", "--as", "donor", "--did", did, "--saw", "order 71 is placed"], /You're done/, 0);

    // The tester finds something: it holds the journey until it's fixed and seen again.
    await says(
      "tester",
      [
        "task",
        "add",
        "It says paid when it isn't",
        "--kind",
        "bug",
        "--sev",
        "major",
        "--parent",
        "1",
        "--body",
        "Refuse the card: the page still says thank you",
      ],
      /task 3/,
      0
    );
    const tested = "put it in each state by the stand-in and read every word shown to each of them";
    await says("tester", ["journey", "verdict", "1", "pass", "--did", tested], /--tried how-many,again/, 2);
    await says("tester", ["journey", "verdict", "1", "pass", "--did", tested, "--tried", "how-many,again"], /can't pass it while/, 2);
    await says("tester", ["journey", "verdict", "1", "issues", "--did", tested, "--found", "3"], /Waiting for fixes: tester/, 0);
    await says("planner", ["journey", "status", "1"], /Waiting for fixes: tester \(it found #3/, 0);
    await says("architect", ["journey", "verdict", "1", "pass", "--did", "read both changes as one, and searched for a second pay path"], /pass at/, 0);
    const fix = commit(home, { "src/pay.ts": "export const pay = 5;\n" });
    await update(store.tasks, "3", (t) => ({ ...t, status: "done" as const, sha: fix }));
    await says("planner", ["task", "status", "1", "done"], /tester \(what it found is settled/, 2);
    await says("tester", ["journey", "verdict", "1", "pass", "--did", tested, "--sha", sha], /doesn't hold #3/, 2);
    await says("tester", ["journey", "verdict", "1", "pass", "--did", tested, "--tried", "how-many", "--tried", "again"], /whole panel has passed/, 0);
    await says("planner", ["journey", "status"], /whole/, 0);
    await says("planner", ["task", "status", "1", "done"], /done/, 0);
    assert.equal((await store.tasks.get("1"))?.status, "done");
    await says("planner", ["journey", "show", "1"], /Merged for it:\n- #2 Choose and pay \(feature, /, 0);

    // Sharper words leave it done; another state is more than its panel passed.
    saveRecord((r) => void (r.goal = "Somebody gives one thing, and both of them know where it is"));
    await says("planner", ["journey", "record", "1", "--file", file], /./, 0);
    assert.equal((await store.tasks.get("1"))?.status, "done");
    saveRecord((r) => void r.states.push({ ...(r.states[2] as (typeof r.states)[0]), id: "stolen", what: "the card is reported stolen" }));
    await says("planner", ["journey", "record", "1", "--file", file, "--why", "a donor met it"], /was done, and is open again/, 0);
    const open = (await store.tasks.get("1")) as Task;
    assert.equal(open.status, "proposed");
    assert.match(notReady(open.journey as JourneyWhole) ?? "", /read by the tester, the architect/);
    await says("walker", ["journey", "verdict", "1", "pass", "--as", "donor", "--did", did, "--saw", "order 71 is placed"], /can't be judged yet/, 2);
  });

  test("a setting turned off, or a role gone, stops holding work at the next claim, watch or register", async () => {
    const home = makeRepo(wholeRaw());
    const run = `${home}-run`;
    const env = (role: string, cwd = home) => ({ cwd, env: { A6G_HOME_DIR: home, A6G_TEAM: "fixture", A6G_ROLE: role, A6G_RUN: run } });
    const store = fileStore(run, "fixture");
    const settings = (change: (raw: RawTeam) => void): void => {
      const raw = JSON.parse(readFileSync(join(home, ".a6g/team.json"), "utf8")) as RawTeam;
      change(raw);
      writeFileSync(join(home, ".a6g/team.json"), JSON.stringify(raw, null, 2));
    };
    const add = (title: string, file: string) => a6g(["task", "add", title, "--kind", "feature", "--parent", "1", "--files", file], env("planner"));
    await a6g(["task", "add", "Give one thing", "--kind", "journey"], env("planner"));
    await update(store.tasks, "1", (t) => ({ ...t, journey: ready({ reads: [ready().reads[0] as JourneyWhole["reads"][0]] }) }));
    await add("Pay", "src/pay.ts");
    await add("Thank", "src/thank.ts");
    for (const id of ["2", "3"]) await update(store.tasks, id, (t) => ({ ...t, status: "approved" as const }));
    git(home, "worktree", "add", "-q", "--detach", `${home}-b`);
    assert.match((await a6g(["task", "claim"], env("builder", `${home}-b`))).out, /nothing to claim/);

    // The architect was the one it waited for: with none on the team, its features can be claimed.
    settings((raw) => void delete raw.roles?.["architect"]);
    const claimed = await a6g(["task", "claim", "2"], env("builder", `${home}-b`));
    assert.equal(claimed.code, 0, claimed.out);
    assert.deepEqual((await store.tasks.get("1"))?.journey?.seats, ["walker", "tester"]);

    // Off, and seen by the watchdog's look at what waits.
    settings((raw) => void (raw.journeys = { whole: false }));
    const lines: string[] = [];
    await settleTeamWaits(
      { name: "fixture", home, run, tasks: { store: "files" } } as never,
      (line) => void lines.push(line),
      (line) => void lines.push(line)
    );
    assert.match(lines.join("\n"), /#1: in step with the team's settings for whole journeys/);
    const off = (await store.tasks.get("1")) as Task;
    assert.equal(isWhole(off), false);
    assert.ok(off.journey?.record, "its record is kept");
    assert.match((await a6g(["journey", "status"], env("planner"))).out, /journeys/);

    // On again: it's whole again, with its record.
    settings((raw) => void (raw.journeys = { whole: true }));
    assert.equal((await a6g(["journey", "status", "1"], env("planner"))).code, 0);
    assert.equal(isWhole((await store.tasks.get("1")) as Task), true);
  });

  test("a scored feature moved to another journey, or out of one, is asked what scoring it would have", async () => {
    const home = makeRepo(wholeRaw());
    const run = tmp("a6g-run-");
    const env = (role: string) => ({ cwd: home, env: { A6G_HOME_DIR: home, A6G_TEAM: "fixture", A6G_ROLE: role, A6G_RUN: run } });
    const store = fileStore(run, "fixture");
    for (const title of ["Give one thing", "Give every month", "An old one"]) await a6g(["task", "add", title, "--kind", "journey"], env("planner"));
    await update(store.tasks, "1", (t) => ({ ...t, journey: ready() }));
    await update(store.tasks, "2", (t) => ({ ...t, journey: ready() }));
    await update(store.tasks, "3", ({ journey: _journey, ...t }) => t as Task);
    await a6g(["task", "add", "Pay", "--kind", "feature", "--parent", "2"], env("planner"));
    await update(store.tasks, "4", (t) => ({ ...t, status: "done" as const, sha: git(home, "rev-parse", "HEAD") }));
    await a6g(["task", "add", "Pay by bank", "--kind", "feature", "--parent", "1"], env("planner"));
    const gate = { asked: "donors", simplify: "none", simplest: "one box" };
    const score = { pain: 1, reach: 1, revenue: 1, wow: 1, distribution: 1, leverage: 1, urgency: 1, risk: 1, confidence: "hunch", size: "M", why: "x" };
    await update(store.tasks, "5", (t) => ({ ...t, status: "proposed" as const, gate, score: score as never }));
    const edit = (...args: string[]) => a6g(["task", "edit", "5", ...args], env("planner"));
    assert.match((await edit("--parent", "none")).out, /which journey is this part of/);
    assert.match((await edit("--parent", "3")).out, /from before journeys kept records/);
    assert.equal((await store.tasks.get("5"))?.parent, "1", "refused, and nothing changed");
    const out = await edit("--parent", "none", "--alone", "it changes how the desk is told, in every journey");
    assert.equal(out.code, 0, out.out);
    assert.equal((await store.tasks.get("5"))?.gate?.alone, "it changes how the desk is told, in every journey");
    const into = await edit("--parent", "2");
    assert.equal(into.code, 0, into.out);
    const moved = (await store.tasks.get("5")) as Task;
    assert.deepEqual([moved.parent, moved.gate?.alone, moved.structure?.state], ["2", undefined, "wanted"], "it adds to what's built there");
  });

  test("a bet's day is moved with why, and only the planner's to", async () => {
    const home = makeRepo(wholeRaw());
    const run = tmp("a6g-run-");
    const env = (role: string) => ({ cwd: home, env: { A6G_HOME_DIR: home, A6G_TEAM: "fixture", A6G_ROLE: role, A6G_RUN: run } });
    const store = fileStore(run, "fixture");
    await a6g(["task", "add", "Give monthly", "--kind", "feature"], env("planner"));
    const bet = { measure: "monthly gifts", goal: "20", until: "2026-12-01" };
    await update(store.tasks, "1", (t) => ({ ...t, status: "done" as const, bet }));
    const later = (role: string, ...args: string[]) => a6g(["task", "bet", "1", "later", ...args], env(role));
    assert.equal((await later("builder", "--until", "2099-01-01", "it isn't promoted yet")).code, 2);
    assert.match((await later("planner", "--until", "2020-01-01", "it isn't promoted yet")).out, /still to come/);
    assert.match((await later("planner", "--until", "2099-01-01")).out, /say why/);
    const moved = await later("planner", "--until", "2099-01-01", "it isn't promoted yet");
    assert.equal(moved.code, 0, moved.out);
    assert.equal((await store.tasks.get("1"))?.bet?.until, "2099-01-01");
  });

  test("extending it waits for the architect, and a new idea names its bet", async () => {
    const home = makeRepo(wholeRaw());
    const run = tmp("a6g-run-");
    const env = (role: string) => ({ cwd: home, env: { A6G_HOME_DIR: home, A6G_TEAM: "fixture", A6G_ROLE: role, A6G_RUN: run } });
    const store = fileStore(run, "fixture");
    await a6g(["task", "add", "Give one thing", "--kind", "journey"], env("planner"));
    await update(store.tasks, "1", (t) => ({ ...t, journey: ready() }));
    await a6g(["task", "add", "Pay", "--kind", "feature", "--parent", "1"], env("planner"));
    await update(store.tasks, "2", (t) => ({ ...t, status: "done" as const, sha: git(home, "rev-parse", "HEAD") }));
    await a6g(
      [
        "task",
        "add",
        "Give every month",
        "--kind",
        "feature",
        "--parent",
        "1",
        "--files",
        "src/month.ts",
        "--body",
        "People who give once say they would give again",
      ],
      env("innovator")
    );
    const score = (id: string, ...more: string[]) =>
      a6g(
        [
          "task",
          "score",
          id,
          "--pain",
          "3",
          "--reach",
          "2",
          "--revenue",
          "0",
          "--wow",
          "1",
          "--distribution",
          "0",
          "--leverage",
          "1",
          "--urgency",
          "1",
          "--risk",
          "1",
          "--confidence",
          "hunch",
          "--size",
          "M",
          "--why",
          "x",
          "--asked",
          "nobody yet",
          "--simplify",
          "none",
          "--simplest",
          "one box",
          "--headline",
          "Let people give monthly?",
          ...more,
        ],
        env("planner")
      );
    assert.match((await score("3")).out, /nobody asked for this one, so it's a bet/);
    assert.match((await score("3", "--measure", "monthly gifts", "--goal", "20", "--until", "2020-01-01")).out, /still to come/);
    const placed = await score("3", "--measure", "monthly gifts, on the admin page", "--goal", "20 people", "--until", "2099-01-01");
    assert.equal(placed.code, 0, placed.out);
    assert.equal((await store.tasks.get("3"))?.structure?.state, "wanted");
    await update(store.tasks, "3", (t) => ({ ...t, status: "approved" as const }));
    assert.match((await a6g(["task", "list", "--claimable"], env("builder"))).out, /no tasks/);
    await a6g(
      [
        "task",
        "add",
        "One way to charge",
        "--kind",
        "chore",
        "--files",
        "src/charge.ts",
        "--body",
        "One function charges a card, for both ways of giving",
      ],
      env("architect")
    );
    const note = [
      "task",
      "structure",
      "3",
      "--reuse",
      "src/pay.ts charges a card; give it a schedule",
      "--data",
      "adds gifts.every, null for one-off; dropped to undo",
      "--note",
      "Don't copy the charge.",
      "--first",
      "4",
    ];
    assert.match((await a6g(note, env("builder"))).out, /architect/);
    const said = await a6g(note, env("architect"));
    assert.equal(said.code, 0, said.out);
    assert.match(said.out, /waits for #4/);
    assert.deepEqual((await store.tasks.get("3"))?.after, ["4"]);
    assert.match(
      (
        await a6g(
          ["task", "structure", "4", "--reuse", "src/pay.ts and its one caller", "--data", "none", "--note", "x", "--first", "3"],
          env("architect")
        )
      ).out,
      /loop/
    );
    assert.match((await a6g(["task", "bet", "3", "kept", "it came to 31 people"], env("planner"))).out, /can't be read until it's built/);
  });
});

describe("the merge queue, the suite and the release, on a team whose journeys are whole", () => {
  const env = (home: string, role?: string) => ({
    cwd: home,
    env: { A6G_HOME_DIR: home, A6G_TEAM: "fixture", A6G_RUN: `${home}-run`, ...(role ? { A6G_ROLE: role } : {}) },
  });

  test("a change to stored data that can't be undone merges once its task says how it is", async () => {
    const home = makeRepo(wholeRaw());
    const store = fileStore(`${home}-run`, "fixture");
    await a6g(["task", "add", "Drop the old note", "--kind", "chore", "--files", "db/"], env(home, "planner"));
    git(home, "checkout", "-q", "-b", "a6g/b1-drop");
    const sha = commit(home, { "db/migrations/002.sql": "ALTER TABLE gifts DROP COLUMN note;\n" });
    git(home, "checkout", "-q", "a6g/next");
    await update(store.tasks, "1", (t) => ({ ...t, status: "review" as const, branch: "a6g/b1-drop", sha }));
    await a6g(["verdict", "review", "a6g/b1-drop", "approve", "--sha", sha, "--risk", "low", "--note", "ok"], env(home, "reviewer"));
    const merge = () => a6g(["merge", "a6g/b1-drop"], env(home, "planner"));
    const refused = await merge();
    assert.equal(refused.code, 2, refused.out);
    assert.match(refused.out, /drops a column.*a6g task structure 1/s);
    const note = (data: string) =>
      a6g(["task", "structure", "1", "--reuse", "nothing reads gifts.note since #12", "--data", data, "--note", "one statement"], env(home, "architect"));
    assert.match((await note("none")).out, /already begun/);
    assert.equal((await note("the notes were copied to gifts.message in 001; restore from there")).code, 0);
    const merged = await merge();
    assert.equal(merged.code, 0, merged.out);
  });

  test("the finish line and a cycle's report say which journeys aren't whole", async () => {
    const home = makeRepo(wholeRaw({ harness: { journeys: "optional" } }));
    const store = fileStore(`${home}-run`, "fixture");
    await a6g(["task", "add", "Give one thing", "--kind", "journey"], env(home, "planner"));
    await a6g(["task", "add", "Pay", "--kind", "feature", "--parent", "1"], env(home, "planner"));
    const sha = git(home, "rev-parse", "HEAD");
    await update(store.tasks, "2", (t) => ({ ...t, status: "done" as const, sha }));
    await update(store.tasks, "1", (t) => ({ ...t, journey: ready() }));
    const report = "Built the way to give one thing, and walked it once from start to finish.";
    const close = async (): Promise<string> => {
      const got = await a6g(["cycle", "close", "--report", report], env(home, "planner"));
      assert.equal(got.code, 0, got.out);
      return readFileSync(/outbox: (.+\.md)/.exec(got.out)?.[1] ?? "", "utf8");
    };
    const early = await a6g(["finish"], env(home, "planner"));
    assert.equal(early.code, 1, early.out);
    assert.match(early.out, /not done \(1\):\n- journey 1 waits for 3 of its panel/);
    assert.match(await close(), /Journeys that aren't whole yet:\n- journey 1 waits for/);

    const verdicts = panelOf(ready()).map((seat) => verdict(seat, [`2@${sha}`]));
    await update(store.tasks, "1", (t) => ({ ...t, status: "done" as const, journey: ready({ verdicts }) }));
    // A business lead who joins now has never seen it: it's done all the same.
    const file = join(home, ".a6g/team.json");
    const raw = JSON.parse(readFileSync(file, "utf8")) as RawTeam;
    writeFileSync(file, JSON.stringify({ ...raw, roles: { ...raw.roles, "business-lead": {} } }));
    const done = await a6g(["finish"], env(home, "planner"));
    assert.equal(done.code, 0, done.out);
    assert.match(await close(), /Every journey is whole\./);
    // Where its tests are asked for, as they are unless the operator says otherwise, there's no finish without a suite.
    writeFileSync(file, JSON.stringify({ ...raw, harness: undefined }));
    assert.match((await a6g(["finish"], env(home, "planner"))).out, /not done/);
  });

  test("each state asks for a passing test of its own", () => {
    const spec = (outcome: "passed" | "failed", ...tags: string[]) =>
      ({ id: `s${++n}`, file: "e2e/a.spec.ts", title: "x", tags, outcome }) as unknown as SuiteRecord["specs"][number];
    const record = (specs: SuiteRecord["specs"]): SuiteRecord => ({
      commit: "a".repeat(40),
      at: "",
      ran: true,
      timedOut: false,
      status: 0,
      specs,
      errors: [],
    });
    const j = journey();
    assert.match(statesUnproven(record([spec("passed", "@journey-1", "@state-choosing")]), j) ?? "", /2 of its states.*given, refused/);
    assert.match(
      statesUnproven(record([spec("passed", "@journey-1", "@state-choosing", "@state-given"), spec("failed", "@journey-1", "@state-refused")]), j) ?? "",
      /1 of its states.*refused/
    );
    assert.equal(
      statesUnproven(record([spec("passed", "@journey-1", "@state-choosing", "@state-given"), spec("passed", "@journey-1", "@state-refused")]), j),
      null,
      "paydown says why it has none"
    );
    assert.equal(statesUnproven(record([]), task({ kind: "journey" })), null);
  });

  test("a finished journey opens again when a feature merges under it", async () => {
    const home = makeRepo(wholeRaw());
    const store = fileStore(`${home}-run`, "fixture");
    await a6g(["task", "add", "Give one thing", "--kind", "journey"], env(home, "planner"));
    await a6g(["task", "add", "Give monthly", "--kind", "feature", "--parent", "1", "--files", "src/m.ts"], env(home, "planner"));
    await update(store.tasks, "1", (t) => ({
      ...t,
      status: "done" as const,
      journey: ready({ verdicts: panelOf(ready()).map((seat) => verdict(seat, [])) }),
    }));
    git(home, "checkout", "-q", "-b", "a6g/b2-month");
    const sha = commit(home, { "src/m.ts": "export const m = 1;\n" });
    git(home, "checkout", "-q", "a6g/next");
    await update(store.tasks, "2", (t) => ({ ...t, status: "review" as const, branch: "a6g/b2-month", sha }));
    await a6g(["verdict", "review", "a6g/b2-month", "approve", "--sha", sha, "--risk", "low", "--note", "ok"], env(home, "reviewer"));
    const merged = await a6g(["merge", "a6g/b2-month"], env(home, "planner"));
    assert.equal(merged.code, 0, merged.out);
    const j = (await store.tasks.get("1")) as Task;
    assert.equal(j.status, "proposed");
    assert.match(j.history.at(-1)?.what ?? "", /its panel hasn't seen/);
  });

  test("a release says what waits and what production lacks, and takes names from the operator only", async () => {
    const home = makeRepo(wholeRaw({ base: "main", release: { maxTasks: 1 } }), { "src/mail.ts": "export const from = process.env.MAIL_FROM;\n" });
    const store = fileStore(`${home}-run`, "fixture");
    await a6g(["task", "add", "Give one thing", "--kind", "journey"], env(home, "planner"));
    await update(store.tasks, "1", (t) => ({ ...t, journey: ready() }));
    await a6g(["task", "add", "Pay", "--kind", "feature", "--parent", "1"], env(home, "planner"));
    const sha = commit(home, { "src/pay.ts": "export const pay = 1;\n" });
    await update(store.tasks, "2", (t) => ({ ...t, status: "done" as const, sha }));
    const first = await a6g(["release", "status"], env(home, "planner"));
    assert.equal(first.code, 1, first.out);
    assert.match(first.out, /into main: 1 merged task \(1 feature\).*no new idea is started past 1/);
    assert.match(first.out, /journey #1 isn't finished: panel 0\/3/);
    assert.match(first.out, /names production has set aren't known/);
    const names = join(tmp("a6g-names-"), "names.txt");
    writeFileSync(names, "GIFT_EMAIL\n");
    assert.match((await a6g(["release", "settings", "--file", names], env(home, "planner"))).out, /operator's to give/);
    const alone = { cwd: home, env: { A6G_RUN: `${home}-run` } };
    assert.match((await a6g(["release", "settings", "--file", names], alone)).out, /kept the 1 names/);
    assert.match((await a6g(["release", "settings", "--none"], env(home, "planner"))).out, /operator's to give/);
    const second = await a6g(["release", "status"], env(home, "planner"));
    assert.match(second.out, /production lacks MAIL_FROM, read at src\/mail.ts:1/);
    assert.doesNotMatch(second.out, /GIFT_EMAIL/);
    // Past what may wait, no new idea is started; a fix still is.
    await a6g(
      ["task", "add", "Give monthly", "--kind", "feature", "--files", "src/m.ts", "--body", "People ask for it, we think"],
      env(home, "innovator")
    );
    await update(store.tasks, "3", (t) => ({ ...t, status: "approved" as const }));
    git(home, "worktree", "add", "-q", "--detach", `${home}-b`);
    const claimed = await a6g(["task", "claim"], { ...env(home, "builder"), cwd: `${home}-b` });
    assert.match(claimed.out, /1 merged tasks? waits? to be promoted/);
  });
});

test("the quality report counts whole journeys, what their panels found, and what people met after", () => {
  const march = { since: Date.parse("2026-03-01T00:00:00Z"), until: Date.parse("2026-04-01T00:00:00Z") };
  const day = (n: number) => `2026-03-${String(n).padStart(2, "0")}T10:00:00.000Z`;
  assert.equal(quality([task({ kind: "journey" })], [], [], march).whole, null, "a team without records hears nothing about them");
  const sat = [
    { ...verdict("walker:donor", []), found: ["2", "3"], at: day(5) },
    { ...verdict("tester", []), found: ["4"], at: day(6) },
    { ...verdict("tester", []), found: ["9"], at: "2026-02-01T00:00:00.000Z" },
  ];
  const closed = task({
    id: "1",
    kind: "journey",
    status: "done",
    journey: ready({ verdicts: sat }),
    history: [{ at: day(10), by: "merge-queue", what: "proposed → done", to: "done" as const }],
  });
  const bug = (id: string, fields: Partial<Task>) => task({ id, kind: "bug", parent: "1", ...fields });
  const q = quality(
    [
      closed,
      task({ id: "5", kind: "journey", journey: newWhole(["tester"]) }),
      bug("6", { by: "operator", createdAt: day(12) }),
      bug("7", { by: "operator", createdAt: day(8) }),
      bug("8", { by: "tester", createdAt: day(12) }),
    ],
    [],
    [],
    march
  );
  assert.deepEqual(q.whole, { recorded: 1, whole: 1, caught: { walker: 2, tester: 1 }, reported: 1 });
  assert.match(
    describeQuality(q).join("\n"),
    /1 whole, 1 with a complete record; their panels found 2 \(walker\), 1 \(tester\); 1 defect reported by people since/
  );
});

test("a new team finishes whole journeys only where its operator asked", async () => {
  const app = makeRepo(baseTeam(), {
    "package.json": JSON.stringify({ name: "shop", dependencies: { next: "16.0.0", react: "19.0.0" } }),
    "app/page.tsx": "export default () => null;\n",
  });
  const draft = draftTeam(detect(app), { name: "shop", branch: "a6g/next", wholeJourneys: true });
  assert.deepEqual([draft.journeys, draft.roles?.["walker"], draft.roles?.["architect"]], [{ whole: true }, { limit: 2 }, { limit: 1 }]);
  const tool = makeRepo(baseTeam(), { "package.json": JSON.stringify({ name: "tool", bin: "cli.js" }), "cli.js": "console.log(1);\n" });
  const plain = draftTeam(detect(app), { name: "shop", branch: "a6g/next" });
  assert.deepEqual([plain.journeys, plain.roles?.["walker"], plain.roles?.["architect"]], [undefined, undefined, undefined]);
  const refused = await a6g(["init", tool, "--whole-journeys", "--no-interview"], { cwd: tool, env: {} });
  assert.equal(refused.code, 2);
  assert.match(refused.out, /--whole-journeys: a journey is walked in a browser/);
});

test("a control keeps its number for the whole walk, and a number is never another's", () => {
  const number = numbering();
  const screen = (...keys: string[]) => ({ text: keys.map((key, i) => `\u0001${i}\u0001 ${key}`).join("\n"), keys });
  assert.equal(number(screen("home", "end Ana's", "end Bo's")).text, "[1] home\n[2] end Ana's\n[3] end Bo's");
  const next = number(screen("home", "end Bo's", "pause"));
  assert.equal(next.text, "[1] home\n[3] end Bo's\n[4] pause", "Ana's went: her number goes with her");
  assert.deepEqual(
    [...next.at],
    [
      [1, 0],
      [3, 1],
      [4, 2],
    ]
  );
  assert.equal(number(screen("end", "end")).text, "[5] end\n[6] end");
  assert.equal(number(screen("end")).text, "[7] end", "nobody can say which of the two is left");
  assert.equal(number(screen("home"), "https://shop.example/pay").text, "[8] home", "in a frame it's another");
});

test("a screen's top that hasn't changed is said to be as it was, and nothing below it is lost", () => {
  const menu = ['[1] link "Home"', '[2] link "Needs"', '[3] link "Payments"', '[4] link "Admin"', "Signed in as staff", '[5] button "Sign out"'].join(
    "\n"
  );
  const [was, is] = [`${menu}\n# Needs\n[6] link \"A jacket\"`, `${menu}\n# A jacket\nNobody is paying for it`];
  const same = sameTop(was, is);
  assert.equal(is.slice(same?.length), "# A jacket\nNobody is paying for it");
  assert.match(same?.said ?? "", /first 6 lines are as they were/);
  assert.equal(sameTop("# Home\nHello", "# Home\nGoodbye"), null, "too little to leave out");
  assert.equal(sameTop("", is), null);
});

test("a walk's words count only past where it began", () => {
  const step = (text: string) => ({ n: 1, at: "", did: "", url: "", title: "", text, notes: [], errors: [] });
  const walk = { steps: [step("Welcome. Your cart"), step("Your cart: Order  placed")] } as unknown as Walk;
  assert.ok(sawWords(walk, "order placed"));
  assert.ok(!sawWords(walk, "Welcome"));
  assert.ok(!sawWords(walk, "Your cart"), "it was there before anything was done");
});

test("each role with a seat has a question, evidence of its own and instructions", () => {
  for (const role of seatsOf(["walker", "tester", "ux-specialist", "security-reviewer", "scaffolder", "architect", "business-lead"]))
    assert.ok(readFileSync(join(ROOT, "plugin/agents", `${role === "walker" ? "walker-blind" : role}.md`), "utf8").length > 500, role);
});
