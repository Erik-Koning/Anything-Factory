import { baseTeam, bash, commit, a6g, git, holds, makeRepo, tmp, write } from "./helpers.ts";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import type { RawTeam } from "../lib/config.ts";
import { machineName } from "../lib/machine.ts";
import { fileStore } from "../lib/tasks/files.ts";
import { betterDiagram, dayOf, type Decided, decisionWords, layout, levelDiagram, levels, lineage, NO_JOURNEY, originWords } from "../lib/tasks/graph.ts";
import { addTask } from "../lib/tasks/add.ts";
import { update } from "../lib/tasks/store.ts";
import {
  branchFor,
  claimRank,
  claimRefusal,
  DEFAULT_WEIGHTS,
  designOpen,
  headlineRefusal,
  ideasQueued,
  journeyDue,
  MERGE,
  moveRefusal,
  STATUSES,
  type Via,
  WATCHDOG,
  type ApprovalRules,
  newTask,
  nowIso,
  nextClaim,
  OPERATOR,
  operatorsToApprove,
  priorityOf,
  type Score,
  statusRefusal,
  type Task,
  ticketOf,
} from "../lib/tasks/model.ts";
import { claimMark, closeMerged, expireClaims, importBoard, markClaim, renewClaims, settleWaits, summary } from "../lib/tasks/ops.ts";

const team = (overrides: RawTeam = {}) =>
  baseTeam({
    roles: {
      planner: {},
      builder: { limit: 2, deny: ["^e2e/"] },
      reviewer: { limit: 1 },
      tester: { limit: 1, write: ["^e2e/"] },
      approver: { limit: 1 },
    },
    ...overrides,
  });

// One team checkout with a run folder of its own (tests run at once, and the default run folder is the team's name).
function setup(raw: RawTeam = team()) {
  const home = makeRepo(raw);
  const run = tmp("a6g-run-");
  const as = (role: string | null, cwd = home) => ({
    cwd,
    env: role ? { A6G_HOME_DIR: home, A6G_TEAM: "fixture", A6G_ROLE: role, A6G_RUN: run } : { A6G_RUN: run },
  });
  // A member's own worktree, on a branch of its own, as T3 Code makes it.
  const worktree = (name: string) => {
    const dir = join(tmp("a6g-wt-"), name);
    git(home, "worktree", "add", "-q", "-b", `wt/${name}`, dir, "a6g/next");
    return realpathSync(dir);
  };
  return { home, run, as, worktree, store: () => fileStore(run, "fixture") };
}

const SCORE = ["--pain", "3", "--reach", "2", "--revenue", "1", "--wow", "2", "--distribution", "1", "--leverage", "2", "--urgency", "1", "--risk", "0"];
const GATE = [
  "--asked",
  "the operator, for repeat users",
  "--simplify",
  "nothing to delete",
  "--simplest",
  "one button",
  "--headline",
  "Let people pick up where they left off?",
];

const task = (fields: Partial<Task> & { id: string }): Task => ({
  ...newTask({ team: "fixture", title: `task ${fields.id}`, kind: "feature", status: "approved", by: "planner", ...fields }),
  version: 1,
  ...fields,
});

describe("the task model", () => {
  test("priority weighs the scores, then confidence and size", () => {
    const top: Score = {
      pain: 3,
      reach: 3,
      revenue: 3,
      wow: 3,
      distribution: 3,
      leverage: 3,
      urgency: 3,
      risk: 3,
      confidence: "data",
      size: "S",
      why: "",
    };
    assert.equal(priorityOf(top), 100);
    assert.equal(priorityOf({ ...top, size: "M" }), 50);
    assert.equal(priorityOf({ ...top, confidence: "hunch" }), 50);
    const painOnly: Score = {
      pain: 3,
      reach: 0,
      revenue: 0,
      wow: 0,
      distribution: 0,
      leverage: 0,
      urgency: 0,
      risk: 0,
      confidence: "data",
      size: "S",
      why: "",
    };
    assert.equal(priorityOf(painOnly), Math.round((100 * 9) / (3 * 14)), "pain weighs 3 of the 14");
    assert.equal(priorityOf(painOnly, { ...DEFAULT_WEIGHTS, pain: 0 }), 0);
  });

  test("a headline is the decision in a line, in the operator's words", () => {
    assert.equal(headlineRefusal("Let donors print their gift as a card?", "--reason"), null);
    assert.match(headlineRefusal("x".repeat(121), "--reason") ?? "", /121 characters: keep it to 120/);
    assert.match(headlineRefusal("Ship it after #12?", "--reason") ?? "", /a task number/);
    assert.match(headlineRefusal("Cache `getTasks` results?", "--reason") ?? "", /code in backticks/);
    assert.match(headlineRefusal("Split receipt.tsx in two?", "the gate") ?? "", /a file's or a library's name .*goes in the gate/);
    assert.match(headlineRefusal("Move the site to Next.js 17?", "--reason") ?? "", /a library's name/);
    assert.equal(headlineRefusal("Keep sign-in at one tap, e.g. by email?", "--reason"), null, "an abbreviation isn't a file");
  });

  test("the planner moves tasks, but never approves its own or marks code done", () => {
    const proposed = task({ id: "1", status: "proposed" });
    assert.match(statusRefusal(proposed, "approved", "planner") ?? "", /doesn't approve its own/);
    assert.equal(statusRefusal(proposed, "approved", OPERATOR), null, "the operator may");
    assert.match(statusRefusal(task({ id: "2", status: "review" }), "done", "planner") ?? "", /merge queue/);
    const journey = task({ id: "3", status: "approved", kind: "journey" });
    assert.match(statusRefusal(journey, "done", "planner", [journey]) ?? "", /done once it's verified/, "an empty journey isn't due");
    const child = task({ id: "9", status: "done", parent: "3" });
    assert.equal(statusRefusal(journey, "done", "planner", [journey, child]), null, "its tasks done, the planner verifies and closes it");
    assert.equal(
      statusRefusal(task({ id: "4", status: "approved", kind: "research" }), "done", "planner"),
      null,
      "research is done when the planner says"
    );
    assert.match(statusRefusal(task({ id: "5", status: "approved" }), "building", "planner") ?? "", /claims/);
    const unblocked = task({ id: "6", status: "blocked", approval: { by: "approver", at: "x", note: "" } });
    assert.equal(statusRefusal(unblocked, "approved", "planner"), null, "a task approved before goes back to approved");
    assert.match(statusRefusal(task({ id: "7", status: "blocked" }), "approved", "planner") ?? "", /never approved/);
    assert.match(statusRefusal(task({ id: "8", status: "proposed" }), "rejected", "builder") ?? "", /only the planner/);
  });

  test("a journey with finished work under it is rejected by the operator only", () => {
    const journey = task({ id: "3", status: "approved", kind: "journey" });
    const open = task({ id: "4", status: "approved", parent: "3" });
    assert.equal(statusRefusal(journey, "rejected", "planner", [journey, open]), null, "nothing finished under it: the planner's to reject");
    const done = task({ id: "5", status: "done", parent: "3" });
    assert.match(
      statusRefusal(journey, "rejected", "planner", [journey, open, done]) ?? "",
      /journey 3 has finished work under it \(#5\), so its tests are still owed, and rejecting it is the operator's call: raise it/
    );
    // Merged once and reopened since: reopening its work isn't a way to drop the journey.
    const reopened = task({ id: "6", status: "approved", parent: "3", history: [{ at: "x", by: MERGE, what: "merged", to: "done", sha: "abc1234" }] });
    assert.match(statusRefusal(journey, "rejected", "planner", [journey, reopened]) ?? "", /finished work under it \(#6\)/);
    assert.equal(statusRefusal(journey, "rejected", OPERATOR, [journey, done]), null, "the operator may");
    assert.equal(statusRefusal(task({ id: "7", status: "approved" }), "rejected", "planner", [done]), null, "only a journey is owed tests");
  });

  test("the move table, walked whole, keeps the rules nobody may break", () => {
    const VIAS: Via[] = ["status", "approve", "reject", "research", "escalate", "claim", "release", "submit", "changes", "merge", "expire", "settle"];
    const ACTORS = ["planner", "approver", "builder", "tester", "reviewer", "ux-specialist", OPERATOR, MERGE, WATCHDOG];
    const approval: ApprovalRules = { mode: "full", maxSize: "XL", findings: "planner" };
    const allowed: string[] = [];
    for (const kind of ["feature", "bug", "journey"] as const)
      for (const from of STATUSES)
        for (const approved of [false, true]) {
          const t = task({
            id: "1",
            kind,
            status: from,
            severity: "major",
            score: { pain: 1, reach: 1, revenue: 1, wow: 1, distribution: 1, leverage: 1, urgency: 1, risk: 1, confidence: "data", size: "S", why: "x" },
            approval: approved ? { by: "approver", at: "x", note: "" } : null,
            by: "tester",
            claim: { role: "builder", machine: "m", worktree: "/w", at: "x", until: new Date(0).toISOString() },
          });
          const ctx = { all: [t], approval, machines: ["m"], worktree: "/w", now: Date.now() };
          for (const via of VIAS)
            for (const actor of ACTORS)
              for (const to of STATUSES)
                if (moveRefusal(t, to, via, actor, ctx) === null) allowed.push(`${kind} ${from}${approved ? "+" : ""} -${via}/${actor}-> ${to}`);
        }
    const moves = (pattern: RegExp) => allowed.filter((m) => pattern.test(m));
    assert.deepEqual(
      moves(/-> building$/).filter((m) => !/-claim\/(builder|tester)->/.test(m)),
      [],
      "only a claim builds"
    );
    assert.deepEqual(
      moves(/^(feature|bug) .* -> done$/).filter((m) => !/-(merge\/merge-queue|status\/operator)->/.test(m)),
      [],
      "code is done when it merges"
    );
    assert.deepEqual(
      moves(/^journey .* -> done$/).filter((m) => /merge/.test(m)),
      [],
      "a journey isn't closed by a merge"
    );
    assert.deepEqual(
      moves(/-> approved$/).filter(
        (m) => /\/planner->/.test(m) && !/^\S+ \S+\+ /.test(m) && !/-release\//.test(m) && !/^bug (triage|proposed) -approve/.test(m)
      ),
      [],
      "the planner approves only what was approved before, and others' findings"
    );
    assert.deepEqual(moves(/-(approve|reject|research|escalate)\/(builder|tester|reviewer|ux-specialist)->/), [], "members don't decide proposals");
    // Nothing gets stuck: from every status but done and rejected, someone on the team can move a task on.
    for (const from of STATUSES.filter((s) => s !== "done" && s !== "rejected"))
      assert.ok(moves(new RegExp(`^feature ${from}\\+? -\\w+/(?!operator)`)).length > 0, `a feature in ${from} can move on without the operator`);
  });

  test("claims follow kind, dependencies and files, in severity then priority order", () => {
    const all = [
      task({ id: "1", status: "done" }),
      task({ id: "2", after: ["1"], priority: 10 }),
      task({ id: "3", after: ["9"], priority: 90 }),
      task({ id: "4", kind: "test" }),
      task({ id: "5", priority: 40, files: ["src/a/"] }),
      task({ id: "6", status: "building", files: ["src/a/b.ts"] }),
      task({ id: "7", priority: 5, severity: "blocker" }),
      task({ id: "8", status: "approved", kind: "journey" }),
      task({ id: "9", status: "proposed" }),
    ];
    assert.match(claimRefusal(all[2] as Task, "builder", all) ?? "", /waits for 9 \(proposed\)/);
    assert.match(claimRefusal(all[3] as Task, "builder", all) ?? "", /test work/);
    assert.match(claimRefusal(all[4] as Task, "builder", all) ?? "", /being built on the same files/);
    assert.match(claimRefusal(all[7] as Task, "builder", all) ?? "", /journey work/);
    assert.match(claimRefusal(all[1] as Task, "reviewer", all) ?? "", /doesn't claim/);
    assert.equal(nextClaim(all, "builder")?.id, "7", "a blocker first, whatever its priority");
    assert.equal(
      nextClaim(
        all.filter((t) => t.id !== "7"),
        "builder"
      )?.id,
      "2"
    );
    assert.equal(nextClaim(all, "tester")?.id, "4");
  });

  test("the scaffolder claims scaffold and test-infra work first, then specs; builders claim none of it", () => {
    const all = [
      task({ id: "1", kind: "test", severity: "blocker" }),
      task({ id: "2", kind: "test-infra", priority: 1 }),
      task({ id: "3", kind: "scaffold", priority: 5 }),
      task({ id: "4", kind: "feature" }),
    ];
    assert.match(claimRefusal(all[2] as Task, "builder", all) ?? "", /scaffold work, which the builder doesn't take/);
    assert.match(claimRefusal(all[1] as Task, "builder", all) ?? "", /test-infra work/);
    assert.match(claimRefusal(all[2] as Task, "tester", all) ?? "", /scaffold work/);
    assert.match(claimRefusal(all[3] as Task, "scaffolder", all) ?? "", /feature work, which the scaffolder doesn't take/);
    assert.equal(nextClaim(all, "scaffolder")?.id, "3", "its own work before a spec, even a blocker spec");
    assert.equal(
      nextClaim(
        all.filter((t) => t.kind !== "scaffold" && t.kind !== "test-infra"),
        "scaffolder"
      )?.id,
      "1",
      "then specs"
    );
    assert.equal(nextClaim(all, "tester")?.id, "1", "a tester takes specs first");
    assert.equal(branchFor(task({ id: "7", title: "Set up Playwright" }), "scaffolder", "a6g"), "a6g/s7-set-up-playwright");
    assert.equal(ticketOf("a6g/s7-set-up-playwright", "a6g"), "7");
  });

  test("claims go in order: what others wait on before it, journeys under way before new ones", () => {
    const prerequisite = [
      task({ id: "1", priority: 80 }),
      task({ id: "2", priority: 10 }),
      task({ id: "3", status: "proposed", priority: 95, after: ["2"] }),
    ];
    assert.equal(nextClaim(prerequisite, "builder")?.id, "2", "a prerequisite takes the priority of what waits on it");
    const farther = [...prerequisite, task({ id: "4", status: "triage", priority: null, after: ["3"] }), task({ id: "5", priority: 5, after: [] })];
    assert.equal(nextClaim(farther, "builder")?.id, "2", "however far down the wait goes");
    const finished = prerequisite.map((t) => (t.id === "3" ? { ...t, status: "done" as const } : t));
    assert.equal(nextClaim(finished, "builder")?.id, "1", "what waits on it is done: its own priority again");

    const journey = [
      task({ id: "10", kind: "journey", status: "approved" }),
      task({ id: "11", parent: "10", status: "done" }),
      task({ id: "12", parent: "10", priority: 20 }),
      task({ id: "13", priority: 70 }),
      task({ id: "14", kind: "journey", status: "approved" }),
      task({ id: "15", parent: "14", priority: 90 }),
    ];
    assert.equal(nextClaim(journey, "builder")?.id, "12", "the journey under way goes on before new work starts");
    assert.equal(nextClaim([...journey, task({ id: "16", priority: 1, severity: "major" })], "builder")?.id, "16", "a major still comes first");

    const severity = [
      task({ id: "20", severity: "minor" }),
      task({ id: "21", severity: "major", status: "proposed", after: ["20"] }),
      task({ id: "22", priority: 50 }),
    ];
    assert.equal(nextClaim(severity, "builder")?.id, "20", "a minor finding a major waits on goes as a major");

    // A prerequisite of journey work goes with that journey, though it isn't in it.
    const prerequisiteOfJourney = [
      ...journey.filter((t) => t.id !== "15"),
      task({ id: "17", parent: "10", priority: 80, after: ["18"] }),
      task({ id: "18", priority: 5 }),
    ];
    assert.deepEqual(
      prerequisiteOfJourney
        .filter((t) => claimRefusal(t, "builder", prerequisiteOfJourney) === null)
        .sort(claimRank(prerequisiteOfJourney))
        .map((t) => t.id),
      ["18", "12", "13"]
    );

    // Work sent back to its own branch comes first within its severity: finishing before starting.
    const rework = [task({ id: "40", priority: 90 }), task({ id: "41", priority: 10, branch: "a6g/b41-x" }), task({ id: "42", severity: "blocker" })];
    assert.deepEqual(
      [...rework].sort(claimRank(rework)).map((t) => t.id),
      ["42", "41", "40"]
    );

    const tie = [task({ id: "30", priority: 40 }), task({ id: "31", priority: 40 }), task({ id: "32", status: "proposed", priority: 40, after: ["31"] })];
    assert.equal(nextClaim(tie, "builder")?.id, "31", "at the same priority, what others wait on first");
    assert.deepEqual(
      [...tie].sort(claimRank(tie)).map((t) => t.id),
      ["31", "30", "32"]
    );
  });

  test("the ideas queue is the features no builder has begun, those waiting on the operator included", () => {
    const all = [
      task({ id: "1", status: "triage" }),
      task({ id: "2", status: "proposed" }),
      task({ id: "3", status: "researching" }),
      task({ id: "4", status: "approved" }),
      task({ id: "5", status: "approved", branch: "a6g/b5-x" }),
      task({ id: "6", status: "building" }),
      task({ id: "7", status: "question" }),
      task({ id: "8", status: "done" }),
      task({ id: "9", status: "approved", kind: "bug", severity: "minor" }),
    ];
    assert.deepEqual(
      ideasQueued(all).map((t) => t.id),
      ["1", "2", "3", "4", "7"]
    );
  });

  test("branch names carry the task's number, which the merge reads back", () => {
    const t = task({ id: "142", title: "Resume a paused recording — after reload!" });
    assert.equal(branchFor(t, "builder", "a6g"), "a6g/b142-resume-a-paused-recording-after-reload");
    assert.equal(branchFor(t, "tester", "team"), "team/t-142-resume-a-paused-recording-after-reload");
    assert.equal(ticketOf("a6g/b142-resume", "a6g"), "142");
    assert.equal(ticketOf("a6g/t-142-resume", "a6g"), "142");
    assert.equal(ticketOf("a6g/b12-x/v2-y", "a6g"), "12");
    assert.equal(ticketOf("a6g/topic", "a6g"), undefined);
  });

  test("a journey is due its verification when its tasks are done", () => {
    const journey = task({ id: "1", kind: "journey", status: "approved" });
    const done = task({ id: "2", parent: "1", status: "done" });
    assert.equal(journeyDue(journey, [journey, done, task({ id: "3", parent: "1", status: "review" })]), false);
    assert.equal(journeyDue(journey, [journey, done, task({ id: "3", parent: "1", status: "rejected" })]), true);
    assert.equal(journeyDue(journey, [journey]), false, "an empty journey isn't done");
  });
});

describe("the file store", { concurrency: true }, () => {
  test("numbers tasks, and replaces only the version it read", async () => {
    const store = fileStore(tmp("a6g-run-"), "fixture");
    const a = await store.tasks.create(newTask({ team: "fixture", title: "a", kind: "feature", status: "proposed", by: "planner" }));
    const b = await store.tasks.create(newTask({ team: "fixture", title: "b", kind: "feature", status: "proposed", by: "planner" }));
    assert.deepEqual([a.id, b.id, a.version], ["1", "2", 1]);
    const first = await store.tasks.replace({ ...a, title: "a2" });
    assert.equal(first?.version, 2);
    assert.equal(await store.tasks.replace({ ...a, title: "stale" }), null, "a write from version 1 after version 2");
    assert.equal((await store.tasks.get("1"))?.title, "a2");
    assert.equal((await store.tasks.createAs("10", { ...a, title: "kept" }))?.id, "10");
    assert.equal(await store.tasks.createAs("10", { ...a }), null);
    assert.equal((await store.tasks.create({ ...a })).id, "11", "later tasks number after an imported one");
    assert.equal(await store.tasks.get("../1"), null);
    const request = await store.requests.create({
      team: "fixture",
      title: "r",
      body: "",
      from: null,
      status: "new",
      tasks: [],
      notes: [],
      createdAt: "",
      updatedAt: "",
      history: [],
    });
    assert.equal(request.id, "r1");
  });

  test("claims made at once never take the same task", async () => {
    const { run, as, worktree } = setup();
    const store = fileStore(run, "fixture");
    for (const id of ["1", "2", "3"])
      await store.tasks.createAs(
        id,
        newTask({ team: "fixture", title: `t${id}`, kind: "feature", status: "approved", by: "planner", files: [`src/${id}/`] })
      );
    const trees = ["a", "b", "c", "d"].map(worktree);
    const results = await Promise.all(trees.map((dir) => a6g(["task", "claim"], as("builder", dir))));
    assert.deepEqual(results.map((r) => r.code).sort(), [0, 0, 0, 3], results.map((r) => r.out).join("\n"));
    const claimed = (await store.tasks.all()).filter((t) => t.status === "building");
    assert.equal(new Set(claimed.map((t) => t.claim?.worktree)).size, 3);
  });
});

describe("a6g task, from proposal to merge", () => {
  test("the planner proposes and scores, the approver approves, a builder claims, submits and the merge closes it", async () => {
    const { home, run, as, worktree, store } = setup();
    // Proposals need the gate and a score; the planner can't approve its own.
    assert.equal((await a6g(["task", "add", "Resume a paused recording"], as("planner"))).code, 0);
    assert.match(
      (await a6g(["task", "score", "1", ...SCORE, "--confidence", "asks", "--size", "M", "--why", "users lose work"], as("planner"))).out,
      /passes the gate first/
    );
    const scored = await a6g(["task", "score", "1", ...SCORE, ...GATE, "--confidence", "asks", "--size", "M", "--why", "users lose work"], as("planner"));
    assert.equal(scored.code, 0, scored.out);
    assert.equal(
      (await store().tasks.get("1"))?.priority,
      priorityOf({ pain: 3, reach: 2, revenue: 1, wow: 2, distribution: 1, leverage: 2, urgency: 1, risk: 0, confidence: "asks", size: "M", why: "" })
    );
    assert.equal((await a6g(["task", "status", "1", "approved"], as("planner"))).code, 2);
    assert.equal((await a6g(["task", "approve", "1"], as("builder"))).code, 2);
    assert.equal((await a6g(["task", "approve", "1", "--note", "fits the direction"], as("approver"))).code, 0);

    // A builder claims it in its own worktree, not the team's checkout, and hands it in on a branch with its number.
    assert.match((await a6g(["task", "claim"], as("builder"))).out, /own worktree/);
    const tree = worktree("b1");
    const claimed = await a6g(["task", "claim"], as("builder", tree));
    assert.equal(claimed.code, 0, claimed.out);
    assert.match(claimed.out, /git branch -m a6g\/b1-resume-a-paused-recording/);
    assert.match((await a6g(["task", "claim"], as("builder", tree))).out, /holds task 1 already/);
    assert.ok(existsSync(claimMark(run, tree)));
    assert.match((await a6g(["task", "submit", "1"], as("builder", tree))).out, /name your branch/);
    git(tree, "branch", "-m", "a6g/b1-resume-a-paused-recording");
    assert.match((await a6g(["task", "submit", "1"], as("builder", tree))).out, /nothing beyond/);
    commit(tree, { "src/resume.ts": "export const resume = true;\n" });
    const submitted = await a6g(["task", "submit", "1"], as("builder", tree));
    assert.equal(submitted.code, 0, submitted.out);
    let t = await store().tasks.get("1");
    assert.deepEqual([t?.status, t?.branch, t?.claim], ["review", "a6g/b1-resume-a-paused-recording", null]);
    assert.ok(!existsSync(claimMark(run, tree)));

    // Changes send it back for another round; the next builder works on the same branch.
    const sha = git(tree, "rev-parse", "HEAD");
    git(tree, "checkout", "-q", "--detach");
    assert.equal(
      (await a6g(["verdict", "review", "a6g/b1-resume-a-paused-recording", "changes", "--sha", sha, "--note", "handle a second reload"], as("reviewer")))
        .code,
      0
    );
    t = await store().tasks.get("1");
    assert.deepEqual([t?.status, t?.rounds], ["approved", 1]);
    assert.match(t?.notes.at(-1)?.text ?? "", /round 1 of 3\): handle a second reload/);
    const again = await a6g(["task", "claim", "1"], as("builder", worktree("b2")));
    assert.match(again.out, /git checkout a6g\/b1-resume-a-paused-recording/);

    // The merge queue closes it.
    await store().tasks.replace({ ...((await store().tasks.get("1")) as Task), status: "review", claim: null });
    assert.equal(
      (await a6g(["verdict", "review", "a6g/b1-resume-a-paused-recording", "approve", "--sha", sha, "--risk", "medium"], as("reviewer"))).code,
      0
    );
    const merged = await a6g(["merge", "a6g/b1-resume-a-paused-recording"], as("planner"));
    assert.equal(merged.code, 0, merged.out);
    t = await store().tasks.get("1");
    assert.equal(t?.status, "done");
    assert.match(t?.history.at(-1)?.what ?? "", /review → done: merged/);
    assert.ok(existsSync(join(home, "src/resume.ts")));
  });

  test("approval: thresholds hold large work for the operator; a journey needs no approval; the operator approves anything", async () => {
    const { as, store } = setup();
    for (const [title, kind, size] of [
      ["Small", "feature", "S"],
      ["Large", "feature", "L"],
      ["Checkout journey", "journey", "M"],
    ] as const) {
      await a6g(["task", "add", title, "--kind", kind], as("planner"));
      const id = String((await store().tasks.all()).length);
      await a6g(["task", "score", id, ...SCORE, ...GATE, "--confidence", "data", "--size", size, "--why", "x"], as("planner"));
    }
    assert.equal((await a6g(["task", "approve", "1"], as("approver"))).code, 0);
    assert.match((await a6g(["task", "approve", "2"], as("approver"))).out, /over this team's M.*escalate/);
    assert.match((await a6g(["task", "list"], as("planner"))).out, /#3 .*journey/);
    assert.doesNotMatch((await a6g(["task", "show", "3"], as("planner"))).out, /approved by/, "nobody had to approve the journey");
    assert.match(
      (await a6g(["task", "escalate", "2", "--reason", "it changes scope"], as("approver"))).out,
      /--recommend/,
      "raised without a recommendation"
    );
    // What only the operator may approve is put to them as a choice that says which option approves it.
    const escalate = ["task", "escalate", "2", "--reason", "it changes scope", "--headline", "Decide it?"];
    assert.match(
      (await a6g([...escalate, "--recommend", "approve it: it's the launch"], as("approver"))).out,
      /this one is the operator's to approve \(size L is over this team's M \(team\.json approval\)\): put the choice to them as options, and say which approves it/
    );
    const choice = [...escalate, "--recommend", "(a) it's the launch", "--options", "Build it as proposed | Not now"];
    assert.match((await a6g(choice, as("approver"))).out, /say which option builds this task as it is written now: --builds <its letter>/);
    assert.equal((await store().tasks.get("2"))?.status, "proposed", "refused, nothing moved");
    assert.equal((await a6g([...choice, "--builds", "a", "--drops", "b"], as("approver"))).code, 0);
    assert.deepEqual((await store().tasks.get("2"))?.ask, {
      reason: "it changes scope",
      recommendation: "(a) it's the launch",
      headline: "Decide it?",
      options: ["Build it as proposed", "Not now"],
      builds: "a",
      drops: "b",
      by: "approver",
      at: (await store().tasks.get("2"))?.ask?.at,
      // Which approval rule sent it up: the operator's inbox says so.
      rule: "the approval rules: size L is over this team's M (team.json approval)",
    });
    assert.equal((await store().tasks.get("2"))?.status, "question");
    assert.equal((await a6g(["task", "approve", "2"], as(null))).code, 0, "the operator answers it");
    assert.equal((await store().tasks.get("2"))?.approval?.by, OPERATOR);
  });

  test("approval: a scored proposal is said to be the operator's exactly when the approver may not approve it", () => {
    const score = (size: Score["size"]): Score => ({
      ...{ pain: 1, reach: 1, revenue: 1, wow: 1, distribution: 1, leverage: 1, urgency: 1, risk: 1 },
      confidence: "data",
      size,
      why: "x",
    });
    const screen = (verdict: "clear" | "risky") => ({ verdict, note: "x", by: "planner", at: nowIso() });
    for (const mode of ["operator", "thresholds", "full"] as const)
      for (const stakeholders of ["operator", "screened"] as const)
        for (const size of ["S", "M", "L", "XL"] as const)
          for (const words of [{}, { request: "r1", screen: screen("clear") }, { request: "r1", screen: screen("risky") }]) {
            const approval: ApprovalRules = { mode, maxSize: "M", findings: "planner", stakeholders };
            const t: Task = {
              ...newTask({ team: "shop", title: "Thing", kind: "feature", status: "proposed", by: "planner", score: score(size), ...words }),
              id: "1",
              version: 1,
            };
            assert.equal(
              operatorsToApprove(t, approval),
              moveRefusal(t, "approved", "approve", "approver", { all: [t], approval }) !== null,
              JSON.stringify({ mode, stakeholders, size, words })
            );
          }
  });

  test("approval: operator mode keeps the approver out; full lets it approve anything", async () => {
    const operator = setup(team({ approval: { mode: "operator" } }));
    await a6g(["task", "add", "Thing"], operator.as("planner"));
    await a6g(["task", "score", "1", ...SCORE, ...GATE, "--confidence", "data", "--size", "XL", "--why", "x"], operator.as("planner"));
    assert.match((await a6g(["task", "approve", "1"], operator.as("approver"))).out, /decided by the operator/);
    const full = setup(team({ approval: { mode: "full" } }));
    await a6g(["task", "add", "Thing"], full.as("planner"));
    await a6g(["task", "score", "1", ...SCORE, ...GATE, "--confidence", "data", "--size", "XL", "--why", "x"], full.as("planner"));
    assert.equal((await a6g(["task", "approve", "1"], full.as("approver"))).code, 0);
  });

  test("a finding the planner rewrote is its own; a journey isn't the approver's; a task being built isn't re-scored", async () => {
    const { as, store } = setup(team({ approval: { mode: "full" } }));
    const body = ["--body", "Steps: open /x, press Save. Nothing happens; it should save."];
    await a6g(["task", "add", "Typo in the footer", "--kind", "bug", "--sev", "minor", ...body], as("builder"));
    await a6g(["task", "edit", "1", "--title", "Rewrite billing for a new provider"], as("planner"));
    assert.match((await a6g(["task", "approve", "1"], as("planner"))).out, /doesn't approve its own/, "rewritten, it's the planner's");
    await a6g(["task", "add", "Checkout", "--kind", "journey"], as("planner"));
    assert.match((await a6g(["task", "approve", "2"], as("approver"))).out, /is a journey/);
    assert.match((await a6g(["task", "reject", "2", "--reason", "x"], as("approver"))).out, /is a journey/);
    // The operator setting a task approved approves it, so a claim of it can be handed back.
    await a6g(["task", "add", "Thing"], as("planner"));
    assert.equal((await a6g(["task", "status", "3", "approved"], as(null))).code, 0);
    assert.equal((await store().tasks.get("3"))?.approval?.by, OPERATOR);
    await update(store().tasks, "3", (t) => ({
      ...t,
      status: "building" as const,
      claim: { role: "builder", machine: "m", worktree: "/w", at: "x", until: "y" },
    }));
    assert.match(
      (await a6g(["task", "score", "3", ...SCORE, ...GATE, "--confidence", "data", "--size", "S", "--why", "x"], as("planner"))).out,
      /once it's back/
    );
    assert.equal((await a6g(["task", "release", "3"], as("planner"))).code, 0);
    assert.equal((await store().tasks.get("3"))?.status, "approved");
  });

  test("the planner approves a finding another member filed, never its own proposal", async () => {
    const { as, store } = setup();
    const body = ["--body", "Steps: open /x, press Save. Nothing happens; it should save."];
    await a6g(["task", "add", "Save does nothing", "--sev", "major", ...body], as("tester"));
    assert.equal((await a6g(["task", "approve", "1", "--note", "real"], as("planner"))).code, 0);
    assert.deepEqual([(await store().tasks.get("1"))?.status, (await store().tasks.get("1"))?.approval?.by], ["approved", "planner"]);
    await a6g(["task", "add", "My idea"], as("planner"));
    await a6g(["task", "score", "2", ...SCORE, ...GATE, "--confidence", "data", "--size", "S", "--why", "x"], as("planner"));
    assert.match((await a6g(["task", "approve", "2"], as("planner"))).out, /doesn't approve its own/);
    await a6g(["task", "add", "Bug the planner saw", "--kind", "bug", "--sev", "minor"], as("planner"));
    assert.match((await a6g(["task", "approve", "3"], as("planner"))).out, /doesn't approve its own/, "nor a finding it filed itself");
    const strict = setup(team({ approval: { findings: "approver" } }));
    await a6g(["task", "add", "Save does nothing", "--sev", "major", ...body], strict.as("tester"));
    assert.match((await a6g(["task", "approve", "1"], strict.as("planner"))).out, /approver decides findings too/);
  });

  test("findings go to triage with a severity and a body; members can't shape tasks", async () => {
    const { as, store } = setup();
    assert.match((await a6g(["task", "add", "Button is dead"], as("tester"))).out, /--sev/);
    assert.match((await a6g(["task", "add", "Button is dead", "--sev", "major"], as("tester"))).out, /what happened/);
    const filed = await a6g(
      ["task", "add", "Button is dead", "--sev", "major", "--body", "Steps: open /x, press Save. Nothing happens; it should save."],
      as("tester")
    );
    assert.equal(filed.code, 0, filed.out);
    assert.deepEqual([(await store().tasks.get("1"))?.status, (await store().tasks.get("1"))?.kind], ["triage", "bug"]);
    assert.equal((await a6g(["task", "edit", "1", "--title", "x"], as("tester"))).code, 2);
    assert.equal((await a6g(["task", "note", "1", "also on phone"], as("tester"))).code, 0);
    assert.equal((await a6g(["task", "status", "1", "proposed", "--reason", "real"], as("planner"))).code, 0);
    assert.match((await a6g(["task", "edit", "1", "--after", "1"], as("planner"))).out, /other than this one/);
  });

  test("the web app adds through the same code: the operator proposes or approves, a stakeholder suggests for triage", async () => {
    const { run } = setup();
    const store = fileStore(run, "fixture");
    const journey = await addTask(store, "fixture", { title: "Checkout", kind: "journey" }, OPERATOR);
    assert.deepEqual([journey.status, journey.by, journey.approval], ["proposed", OPERATOR, null]);
    const approved = await addTask(store, "fixture", { title: "Pay by card", kind: "feature", parent: `#${journey.id}`, approved: true }, OPERATOR);
    assert.equal(approved.status, "approved");
    assert.equal(approved.parent, journey.id);
    assert.deepEqual(approved.approval?.by, OPERATOR);
    // Only the operator adds work approved: the planner's is a proposal whatever it asks for.
    assert.equal((await addTask(store, "fixture", { title: "x", kind: "feature", approved: true }, "planner")).status, "proposed");

    const steps = "Steps: open the cart, press Pay. Nothing happens; it should pay.";
    const suggested = await addTask(
      store,
      "fixture",
      { title: "Pay does nothing", kind: "bug", severity: "major", body: steps, after: [approved.id], from: "s2" },
      "stakeholder"
    );
    assert.deepEqual([suggested.status, suggested.by, suggested.from, suggested.after], ["triage", "stakeholder", "s2", [approved.id]]);
    assert.equal(suggested.history[0]?.what, "added as triage, from the web app by stakeholder s2");
    assert.equal(approved.history[0]?.what, "added as approved", "the CLI's own adds say nothing more");
    // A suggestion is held to a member's finding: a severity for a bug, and a body that says what happened.
    await assert.rejects(addTask(store, "fixture", { title: "Broken", kind: "bug", body: steps }, "stakeholder"), /--sev/);
    await assert.rejects(addTask(store, "fixture", { title: "Broken", kind: "feature", body: "short" }, "stakeholder"), /what happened/);
    await assert.rejects(addTask(store, "fixture", { title: "x", kind: "feature", parent: approved.id }, OPERATOR), /isn't one/);
    await assert.rejects(addTask(store, "fixture", { title: "x", kind: "feature", after: ["99"] }, OPERATOR), /no task 99/);
    await assert.rejects(addTask(store, "fixture", { title: "  ", kind: "feature" }, OPERATOR), /title/);
    // Promoting a request is the planner's (and the operator's).
    await assert.rejects(addTask(store, "fixture", { title: "x", kind: "feature", body: steps, request: "r1" }, "stakeholder"), /planner's/);
    assert.equal((await store.tasks.all()).length, 4);
    // The planner never approves a suggestion itself, even a bug with its severity: the approver or the operator does.
    const ctx = { all: await store.tasks.all(), approval: { mode: "thresholds" as const, maxSize: "M" as const, findings: "planner" as const } };
    assert.match(moveRefusal(suggested, "approved", "approve", "planner", ctx) ?? "", /suggested from the web app/);
    // It's proposed once the planner has screened it (test/screen.test.ts).
    assert.match(moveRefusal(suggested, "proposed", "status", "planner", ctx) ?? "", /screen them first/);
    const screened = { ...suggested, screen: { verdict: "clear" as const, by: "planner", at: suggested.createdAt, note: "a receipt; nothing leaves" } };
    assert.equal(moveRefusal(screened, "proposed", "status", "planner", ctx), null);
    assert.equal(moveRefusal(suggested, "approved", "approve", OPERATOR, ctx), null);
  });

  test("a journey is due its verification when its last task merges", async () => {
    const { run } = setup();
    const store = fileStore(run, "fixture");
    await store.tasks.createAs("1", newTask({ team: "fixture", title: "journey", kind: "journey", status: "approved", by: "planner" }));
    await store.tasks.createAs("2", newTask({ team: "fixture", title: "a", kind: "feature", status: "done", parent: "1", by: "planner" }));
    await store.tasks.createAs("3", newTask({ team: "fixture", title: "b", kind: "feature", status: "review", parent: "1", by: "planner" }));
    await store.tasks.createAs(
      "4",
      newTask({
        team: "fixture",
        title: "c",
        kind: "feature",
        status: "building",
        by: "planner",
        claim: { role: "builder", machine: "m", worktree: "/w", at: "x", until: "y" },
      })
    );
    assert.deepEqual(await closeMerged(store, ["3", "4", "99"], { branch: "a6g/b3-b", sha: "abc" }), {
      closed: ["3"],
      skipped: ["#4 is being built by the builder on m"],
    });
    assert.equal((await store.tasks.get("4"))?.status, "building", "a task someone is building isn't closed out from under them");
    const all = await store.tasks.all();
    assert.equal(journeyDue(all.find((t) => t.id === "1") as Task, all), true);
  });

  test("a graph for BetterDiagrams: a band per journey, columns by dependency", async () => {
    const { run, as } = setup();
    const store = fileStore(run, "fixture");
    await store.tasks.createAs("1", newTask({ team: "fixture", title: "journey", kind: "journey", status: "approved", by: "planner" }));
    await store.tasks.createAs("2", newTask({ team: "fixture", title: "first", kind: "feature", status: "approved", parent: "1", by: "planner" }));
    await store.tasks.createAs(
      "3",
      newTask({ team: "fixture", title: "second", kind: "feature", status: "approved", parent: "1", after: ["2"], by: "planner" })
    );
    await store.tasks.createAs("4", newTask({ team: "fixture", title: "loose", kind: "bug", status: "triage", by: "tester" }));
    assert.equal((await a6g(["task", "graph"], as("builder"))).code, 0);
    const doc = JSON.parse(readFileSync(join(run, "task-graph.json"), "utf8"));
    const node = (id: string) => doc.nodes.find((n: { id: string }) => n.id === id);
    assert.equal(node("j1").kind, "group");
    assert.equal(node("t2").parentId, "j1");
    assert.ok(node("t3").x > node("t2").x, "after its dependency");
    assert.equal(node("t4").parentId, "none");
    assert.deepEqual(
      doc.edges.map((e: { source: string; target: string }) => [e.source, e.target]),
      [["t2", "t3"]]
    );
  });
});

describe("raising to the operator, and waiting on other tasks", () => {
  test("a question carries why it's the operator's and the team's recommendation; the operator raising one gives the reason", async () => {
    const { as, store } = setup();
    for (const title of ["Which consent words", "Open the staff pages", "Mine to think about"]) await a6g(["task", "add", title], as("planner"));
    assert.match((await a6g(["task", "status", "1", "question"], as("planner"))).out, /--reason/);
    assert.match((await a6g(["task", "status", "1", "question", "--reason", "consent wording is the operator's"], as("planner"))).out, /--recommend/);
    assert.equal((await store().tasks.get("1"))?.status, "proposed", "refused, nothing moved");
    // It leads with the decision in a line, its options as outcomes and a short recommendation that picks one.
    const lead = ["task", "status", "1", "question", "--reason", "consent wording is the operator's", "--recommend", "(b) the plain draft"];
    const judged = ["--topic", "product", "--stakes", "high", "--confidence", "low"];
    assert.match((await a6g([...lead, ...judged], as("planner"))).out, /lead with the decision, in one line .*--headline/);
    assert.match((await a6g([...lead, ...judged, "--headline", `Which words ${"very ".repeat(30)}?`], as("planner"))).out, /keep it to 120/);
    const headed = [...lead, "--headline", "Which consent words do people see?"];
    assert.match((await a6g([...headed, ...judged, "--options", "The plain draft"], as("planner"))).out, /two options or more/);
    assert.match(
      (await a6g([...headed, ...judged, "--options", `The plain draft | ${"A long one ".repeat(10)}`], as("planner"))).out,
      /each option is an outcome in a few words, at most 80 characters/
    );
    assert.match(
      (
        await a6g(
          [
            "task",
            "status",
            "1",
            "question",
            "--reason",
            "r",
            "--headline",
            "Which words?",
            "--options",
            "a | b",
            "--recommend",
            "the plain one",
            ...judged,
          ],
          as("planner")
        )
      ).out,
      /start the recommendation with the option it picks, \(a\) to \(b\)/
    );
    assert.equal((await store().tasks.get("1"))?.status, "proposed", "refused, nothing moved");
    // The planner's own question says how it judged it, and the working agreement says whether it's asked.
    const question = [...headed, "--options", "(a) The operator's own words | (b) The plain draft"];
    assert.match((await a6g(question, as("planner"))).out, /say what the question is about: --topic product\|scope/);
    assert.match((await a6g([...question, "--topic", "product", "--stakes", "high"], as("planner"))).out, /--confidence low\|medium\|high/);
    const theirs = await a6g([...question, "--topic", "product", "--stakes", "low", "--confidence", "low"], as("planner"));
    assert.match(
      theirs.out,
      /under the working agreement this one is yours to decide \(balanced: low stakes with low confidence is decided\): decide it, and record it: a6g decision record .* --topic product --stakes low --confidence low --task 1/
    );
    assert.equal((await store().tasks.get("1"))?.status, "proposed", "refused, nothing moved");
    // With options, it says what they do to the task: here neither is the task as written.
    const asked = [...question, "--topic", "product", "--stakes", "high", "--confidence", "low"];
    assert.match(
      (await a6g(asked, as("planner"))).out,
      /say which option builds this task as it is written now: --builds <its letter> .*or --builds none/
    );
    assert.equal((await store().tasks.get("1"))?.status, "proposed", "refused, nothing moved");
    const raised = await a6g([...asked, "--builds", "none"], as("planner"));
    assert.equal(raised.code, 0, raised.out);
    assert.match(raised.out, /raised to the operator/);
    assert.deepEqual((({ at: _at, ...ask }) => ask)((await store().tasks.get("1"))?.ask ?? { at: "" }), {
      reason: "consent wording is the operator's",
      recommendation: "(b) the plain draft",
      headline: "Which consent words do people see?",
      options: ["The operator's own words", "The plain draft"],
      by: "planner",
      topic: "product",
      stakes: "high",
      confidence: "low",
      rule: "balanced: high stakes with low confidence is asked",
      agreement: null,
    });
    const shown = (await a6g(["task", "show", "1"], as("planner"))).out;
    assert.match(shown, /decide: Which consent words do people see\?\n {2}\(a\) The operator's own words\n {2}\(b\) The plain draft/);
    assert.match(shown, /the team recommends: \(b\) the plain draft/);
    assert.match(
      shown,
      /asked because: balanced: high stakes with low confidence is asked \(product, stakes high, confidence low; the default agreement\)/
    );
    // A recommendation that changed, or one added to a question raised before they were required.
    assert.equal(
      (
        await a6g(
          ["task", "ask", "1", "--reason", "consent wording is the operator's", "--headline", "Decide it?", "--recommend", "(a) the operator's words"],
          as("planner")
        )
      ).code,
      0
    );
    assert.equal((await store().tasks.get("1"))?.ask?.recommendation, "(a) the operator's words");
    assert.equal((await store().tasks.get("1"))?.ask?.rule, "balanced: high stakes with low confidence is asked", "how it was judged stays");
    // Judged again, it's routed again: asked still, or the planner's to decide.
    const again = [
      "task",
      "ask",
      "1",
      "--reason",
      "consent wording is the operator's",
      "--headline",
      "Decide it?",
      "--recommend",
      "(a) the operator's words",
    ];
    assert.match((await a6g([...again, "--topic", "product", "--stakes", "medium", "--confidence", "medium"], as("planner"))).out, /yours to decide/);
    assert.match((await a6g([...again, "--topic", "privacy"], as("planner"))).out, /--stakes low\|medium\|high/);
    assert.equal((await a6g([...again, "--topic", "privacy", "--stakes", "low", "--confidence", "high"], as("planner"))).code, 0);
    assert.match((await store().tasks.get("1"))?.ask?.rule ?? "", /privacy is always the operator's/);
    assert.match(
      (await a6g(["task", "ask", "2", "--reason", "x", "--headline", "Decide it?", "--recommend", "y"], as("planner"))).out,
      /only a question or a blocked task/
    );
    assert.match(
      (await a6g(["task", "ask", "1", "--reason", "x", "--headline", "Decide it?", "--recommend", "y"], as("builder"))).out,
      /the planner and the approver raise/
    );
    // The operator raising one to themselves needn't recommend.
    assert.equal((await a6g(["task", "status", "3", "question", "--reason", "I want to think about it"], as(null))).code, 0);
    // Moving on clears the ask.
    assert.equal((await a6g(["task", "status", "1", "proposed"], as("planner"))).code, 0);
    assert.equal((await store().tasks.get("1"))?.ask, null);
  });

  test("a branch that checks less is raised with its commit, which the operator can allow from the web app", async () => {
    const { home, as, store } = setup();
    await a6g(["task", "add", "Drop the old checkout test"], as("planner"));
    git(home, "checkout", "-q", "-b", "a6g/b1-drop");
    const sha = commit(home, { "e2e/old.spec.ts": "// gone\n" }, "drop it");
    git(home, "checkout", "-q", "a6g/next");
    const raise = ["task", "status", "1", "blocked", "--reason", "Only you can let the tests check less.", "--headline", "Let the old checkout test go?"];
    const recommend = ["--recommend", "Allow it: the new flow's test covers checkout"];
    assert.equal((await a6g([...raise, ...recommend, "--allow-commit", `a6g/b1-drop@${sha.slice(0, 9)}`], as("planner"))).code, 0);
    assert.deepEqual((await store().tasks.get("1"))?.ask?.allow, { branch: "a6g/b1-drop", sha }, "the exact commit, in full");
    assert.match((await a6g(["task", "show", "1"], as("planner"))).out, new RegExp(`the commit to allow: a6g/b1-drop at ${sha.slice(0, 9)}`));
    // Raised again without it, it keeps it; taken off with none.
    const again = ["task", "ask", "1", "--reason", "Only you can let the tests check less.", "--headline", "Let the old checkout test go?", ...recommend];
    assert.equal((await a6g(again, as("planner"))).code, 0);
    assert.equal((await store().tasks.get("1"))?.ask?.allow?.sha, sha);
    assert.equal((await a6g([...again, "--allow-commit", "none"], as("planner"))).code, 0);
    assert.equal((await store().tasks.get("1"))?.ask?.allow, undefined);
    // Only a commit there is, named as the merge queue names it, with the branch raised to the operator.
    assert.match((await a6g([...again, "--allow-commit", "a6g/b1-drop"], as("planner"))).out, /--allow-commit <branch>@<commit>/);
    assert.match((await a6g([...again, "--allow-commit", "a6g/b1-drop@deadbeef1"], as("planner"))).out, /deadbeef1 isn't a commit in the team's checkout/);
    assert.match(
      (await a6g(["task", "status", "1", "blocked", "--reason", "the queue refused it", "--allow-commit", `a6g/b1-drop@${sha}`], as("planner"))).out,
      /--allow-commit goes with raising the branch to the operator/
    );
  });

  test("a block says what it's on: a reason (the planner's), raised with a recommendation, or other tasks it waits on", async () => {
    const { as, store } = setup();
    for (const title of ["Ship to Canada", "Handover log rows", "Handover log filter"]) await a6g(["task", "add", title], as("planner"));
    assert.match((await a6g(["task", "status", "1", "blocked"], as("planner"))).out, /--reason "…", or --waits-on/);
    assert.equal((await a6g(["task", "status", "1", "blocked", "--reason", "the carrier's sandbox is down"], as("planner"))).code, 0);
    assert.equal((await store().tasks.get("1"))?.ask, null, "the planner's to sort, not raised");
    assert.equal((await a6g(["task", "status", "1", "proposed"], as("planner"))).code, 0);
    assert.equal(
      (
        await a6g(
          [
            "task",
            "status",
            "1",
            "blocked",
            "--reason",
            "only the operator holds the key",
            "--headline",
            "Decide it?",
            "--recommend",
            "add it to the vault",
          ],
          as("planner")
        )
      ).code,
      0
    );
    assert.equal((await store().tasks.get("1"))?.ask?.recommendation, "add it to the vault");
    assert.match((await a6g(["task", "status", "2", "blocked", "--waits-on", "2"], as("planner"))).out, /can't wait on itself/);
    assert.match((await a6g(["task", "status", "2", "blocked", "--waits-on", "99"], as("planner"))).out, /no task #99/);
    assert.match((await a6g(["task", "status", "2", "blocked", "--waits-on", "3", "--then", "later"], as("planner"))).out, /--then close/);
    const folded = await a6g(
      ["task", "status", "2", "blocked", "--waits-on", "#3", "--then", "close", "--reason", "folded into #3: the same component"],
      as("planner")
    );
    assert.equal(folded.code, 0, folded.out);
    assert.match(folded.out, /waiting on #3 \(then close\)/);
    assert.deepEqual([(await store().tasks.get("2"))?.wait?.on, (await store().tasks.get("2"))?.wait?.then], [["3"], "close"]);
    assert.match((await a6g(["task", "show", "2"], as("planner"))).out, /waits on #3, then closes \(folded into them\)/);
    // A task parked before it could say so says it in place: what it waits on, or that it's the operator's now.
    assert.equal((await a6g(["task", "status", "1", "blocked", "--waits-on", "3", "--reason", "the key comes with #3"], as(null))).code, 0);
    assert.deepEqual(
      [(await store().tasks.get("1"))?.status, (await store().tasks.get("1"))?.wait?.on, (await store().tasks.get("1"))?.ask],
      ["blocked", ["3"], null]
    );
    assert.match((await a6g(["task", "status", "1", "blocked", "--waits-on", "3"], as("builder"))).out, /only the planner/);
  });

  test("a task waiting on others closes, goes back to work or back to the planner as they settle, at the merge or the watchdog's run", async () => {
    const run = tmp("a6g-run-");
    const store = fileStore(run, "fixture");
    const add = (fields: Partial<Task> & Pick<Task, "title" | "status">) =>
      store.tasks.create(newTask({ team: "fixture", kind: "feature", by: "planner", ...fields }));
    const wait = (on: string[], then: "close" | "resume") => ({ on, then, by: "planner", at: nowIso() });
    const fix = await add({ title: "Handover log filter", status: "approved", approval: { by: "approver", at: "x", note: "" } });
    const folded = await add({ title: "Handover log rows", status: "blocked", wait: wait([fix.id], "close") });
    const after = await add({
      title: "Export the log",
      status: "blocked",
      approval: { by: "approver", at: "x", note: "" },
      wait: wait([fix.id], "resume"),
    });
    const never = await add({ title: "Print the log", status: "blocked", wait: wait([fix.id], "resume") });
    const dropped = await add({ title: "Old idea", status: "proposed" });
    const orphan = await add({ title: "Follows the old idea", status: "blocked", wait: wait([dropped.id], "close") });
    // Nothing moves while what they wait on is still going.
    assert.deepEqual(await settleWaits(store, WATCHDOG), []);
    // The merge closes the fix and what was folded into it; what waited goes back to work, or back to the planner.
    const merged = await closeMerged(store, [fix.id], { branch: "a6g/b1-filter", sha: "abc" });
    assert.deepEqual(merged.closed, [fix.id, folded.id]);
    const now = async (id: string) => (await store.tasks.get(id))?.status;
    assert.deepEqual([await now(folded.id), await now(after.id), await now(never.id)], ["done", "approved", "proposed"]);
    assert.match((await store.tasks.get(folded.id))?.history.at(-1)?.what ?? "", /done with #1, which it was folded into/);
    assert.equal((await store.tasks.get(folded.id))?.wait, null);
    // A rejected one sends what waited on it back to the planner.
    await update(store.tasks, dropped.id, (t) => ({ ...t, status: "rejected" as const }));
    assert.deepEqual(
      (await settleWaits(store, WATCHDOG)).map((s) => [s.id, s.to]),
      [[orphan.id, "proposed"]]
    );
    assert.match((await store.tasks.get(orphan.id))?.history.at(-1)?.what ?? "", /rejected or removed: the planner decides it again/);
    // Only the merge queue and the watchdog settle, and only as the wait says.
    const blockedAgain = await add({ title: "Waits on nothing", status: "blocked" });
    assert.match(moveRefusal(blockedAgain, "done", "settle", WATCHDOG, { all: await store.tasks.all() }) ?? "", /waits on no other task/);
    assert.match(moveRefusal(blockedAgain, "done", "settle", "planner", { all: [] }) ?? "", /doesn't settle tasks/);
  });

  test("a journey folded into tasks closes only where its specs can be checked: the merge queue, with its proof", async () => {
    const store = fileStore(tmp("a6g-run-"), "fixture");
    const add = (fields: Partial<Task> & Pick<Task, "title" | "status">) =>
      store.tasks.create(newTask({ team: "fixture", kind: "feature", by: "planner", ...fields }));
    const fix = await add({ title: "Last fix", status: "approved", approval: { by: "approver", at: "x", note: "" } });
    const journey = await add({
      title: "Pay a need",
      kind: "journey",
      status: "blocked",
      wait: { on: [fix.id], then: "close", by: "planner", at: nowIso() },
    });
    await update(store.tasks, fix.id, (t) => ({ ...t, status: "done" as const }));
    // The watchdog can't read the suite's results: it leaves the journey for the merge queue.
    assert.deepEqual(await settleWaits(store, WATCHDOG), []);
    assert.deepEqual(await settleWaits(store, MERGE, () => "1 of journey 2's tests didn't pass"), []);
    assert.equal((await store.tasks.get(journey.id))?.status, "blocked");
    assert.deepEqual(
      (await settleWaits(store, MERGE, () => null)).map((s) => [s.id, s.to]),
      [[journey.id, "done"]]
    );
  });
});

describe("claims over time", () => {
  test("the heartbeat renews a claim; the watchdog's expiry returns a stale one", async () => {
    const { run, worktree } = setup();
    const store = fileStore(run, "fixture");
    const tree = worktree("hb");
    const past = new Date(Date.now() - 60_000).toISOString();
    await store.tasks.createAs(
      "1",
      newTask({
        team: "fixture",
        title: "a",
        kind: "feature",
        status: "building",
        by: "planner",
        claim: { role: "builder", machine: machineName(), worktree: tree, at: past, until: past },
      })
    );
    await store.tasks.createAs(
      "2",
      newTask({
        team: "fixture",
        title: "b",
        kind: "feature",
        status: "building",
        by: "planner",
        claim: { role: "builder", machine: "m", worktree: "/elsewhere", at: past, until: past },
      })
    );
    markClaim(run, tree, ["1"]);
    const old = new Date(Date.now() - 10 * 60_000);
    utimesSync(claimMark(run, tree), old, old);
    assert.equal(await renewClaims(async () => store, run, tree, 45), 1);
    assert.ok(Date.parse((await store.tasks.get("1"))?.claim?.until ?? "") > Date.now() + 40 * 60_000);
    assert.equal(await renewClaims(async () => store, run, tree, 45), 0, "not again within five minutes");
    assert.deepEqual(await expireClaims(store), ["2"]);
    assert.deepEqual([(await store.tasks.get("2"))?.status, (await store.tasks.get("2"))?.claim], ["approved", null]);
    assert.equal((await store.tasks.get("1"))?.status, "building");
  });

  test("the stop hook keeps a builder from stopping on a claim it hasn't handed in", async () => {
    const { home, run, as, worktree } = setup();
    const store = fileStore(run, "fixture");
    await store.tasks.createAs("1", newTask({ team: "fixture", title: "a", kind: "feature", status: "approved", by: "planner" }));
    const tree = worktree("stop");
    assert.equal((await a6g(["task", "claim"], as("builder", tree))).code, 0);
    const stop = () =>
      spawnSync(process.execPath, [join(import.meta.dirname, "..", "plugin", "hooks", "stop.ts")], {
        input: JSON.stringify({ session_id: `s-${Math.random()}`, cwd: tree, agent_type: "a6g:builder" }),
        env: { ...process.env, A6G_TEAM: "fixture", A6G_HOME_DIR: home, A6G_ROLE: "builder", A6G_RUN: run, CLAUDE_PROJECT_DIR: tree },
        encoding: "utf8",
      });
    const idle = stop();
    assert.equal(idle.status, 2, idle.stderr);
    assert.match(idle.stderr, /a6g task release 1 --blocked/);
    git(tree, "branch", "-m", "a6g/b1-a");
    commit(tree, { "src/a.ts": "a\n" });
    const built = stop();
    assert.equal(built.status, 2);
    assert.match(built.stderr, /a6g task submit 1/);
    assert.equal((await a6g(["task", "submit", "1"], as("builder", tree))).code, 0);
    assert.equal(stop().status, 0);
  });

  test("the stop hook runs the gate once a commit: stopping again on one that passed doesn't run it again", async () => {
    const runs = join(tmp("a6g-gate-"), "runs");
    const { home, run, as, worktree } = setup(team({ gate: { full: "true", quick: `echo ran >> ${runs}` } }));
    const store = fileStore(run, "fixture");
    await store.tasks.createAs("1", newTask({ team: "fixture", title: "a", kind: "feature", status: "approved", by: "planner" }));
    const tree = worktree("gate");
    assert.equal((await a6g(["task", "claim"], as("builder", tree))).code, 0);
    const stop = () =>
      spawnSync(process.execPath, [join(import.meta.dirname, "..", "plugin", "hooks", "stop.ts")], {
        input: JSON.stringify({ session_id: `s-${Math.random()}`, cwd: tree, agent_type: "a6g:builder" }),
        env: { ...process.env, A6G_TEAM: "fixture", A6G_HOME_DIR: home, A6G_ROLE: "builder", A6G_RUN: run, CLAUDE_PROJECT_DIR: tree },
        encoding: "utf8",
      });
    const gated = () => (existsSync(runs) ? readFileSync(runs, "utf8").trim().split("\n").length : 0);
    git(tree, "branch", "-m", "a6g/b1-a");
    commit(tree, { "src/a.ts": "a\n" });
    // Waiting on something it started, it's told why stopping can't be the wait.
    const first = stop();
    assert.equal(first.status, 2);
    assert.match(first.stderr, /a6g task submit 1 .*nothing wakes you to carry on after that: wait for anything you started now, in this turn/);
    assert.equal(stop().status, 2);
    assert.equal(gated(), 1, "the same commit, gated once");
    commit(tree, { "src/b.ts": "b\n" });
    assert.equal(stop().status, 2);
    assert.equal(gated(), 2, "a new commit is gated again");
    assert.equal((await a6g(["task", "submit", "1"], as("builder", tree))).code, 0);
    assert.equal(stop().status, 0);
    assert.equal(gated(), 2, "nor again once it's handed in");
  });

  test("a scaffolder's test-infra work that changes product code is refused at submit, as the merge would refuse it", async () => {
    const roles = { planner: {}, builder: {}, reviewer: {}, scaffolder: {} };
    const { run, as, worktree } = setup(team({ roles }));
    const store = fileStore(run, "fixture");
    await store.tasks.createAs("1", newTask({ team: "fixture", title: "harness", kind: "test-infra", status: "approved", by: "planner" }));
    const tree = worktree("harness");
    assert.equal((await a6g(["task", "claim", "1"], as("scaffolder", tree))).code, 0);
    git(tree, "branch", "-m", "a6g/s1-harness");
    commit(tree, { "e2e/home.spec.ts": "test('home', () => {});\n", "src/testid.ts": "export const testid = 'app';\n" });
    const refused = await a6g(["task", "submit", "1"], as("scaffolder", tree));
    assert.notEqual(refused.code, 0);
    assert.match(
      refused.out,
      /is test-infra work, which changes test and harness files only, and it changes src\/testid\.ts: the merge would refuse it\. Undo it with a commit/
    );
    assert.equal((await store.tasks.get("1"))?.status, "building", "still the scaffolder's");
    // Undone with a commit, the branch keeps its history and goes to review.
    git(tree, "rm", "-q", "src/testid.ts");
    git(tree, "commit", "-q", "-m", "Take the product change out");
    const handed = await a6g(["task", "submit", "1"], as("scaffolder", tree));
    assert.equal(handed.code, 0, handed.out);
    assert.equal((await store.tasks.get("1"))?.status, "review");
  });

  // Said at the merge alone, it came hours later, after the reviews and the wait in the line.
  test("a branch outside its role's lane, or that changes a journey's proof, is refused at submit, as the merge would refuse it", async () => {
    const roles = { planner: {}, builder: { deny: ["^infra/"] }, reviewer: {}, tester: { write: ["^e2e/"] } };
    const { run, as, worktree } = setup(team({ roles }));
    const store = fileStore(run, "fixture");
    await store.tasks.createAs("1", newTask({ team: "fixture", title: "pay", kind: "bug", status: "approved", by: "planner" }));
    const tree = worktree("pay");
    assert.equal((await a6g(["task", "claim", "1"], as("builder", tree))).code, 0);
    git(tree, "branch", "-m", "a6g/b1-pay");
    const submit = () => a6g(["task", "submit", "1"], as("builder", tree));
    commit(tree, { "infra/main.tf": "x\n", "src/pay.ts": "export const pay = 1;\n" });
    assert.match(
      (await submit()).out,
      /changes files outside the builder's lane: infra\/main\.tf: the merge would refuse it.*a6g task release 1 --blocked/s
    );
    git(tree, "rm", "-q", "infra/main.tf");
    commit(tree, { "e2e/pay.spec.ts": 'import { test } from "@playwright/test";\ntest("pays @journey-3", async () => {});\n' });
    assert.match((await submit()).out, /changes e2e\/pay\.spec\.ts, where a journey's tests are, and a journey's proof comes from a tester/);
    git(tree, "rm", "-q", "e2e/pay.spec.ts");
    // A test of its own that proves no journey is the builder's to write.
    commit(tree, { "src/pay.test.ts": "test('pay', () => {});\n" });
    const handed = await submit();
    assert.equal(handed.code, 0, handed.out);
    assert.equal((await store.tasks.get("1"))?.status, "review");
  });
});

describe("a 0.3 files board", () => {
  test("comes across ticket by ticket, keeping numbers, once", async () => {
    const { home, run, as } = setup();
    write(join(home, ".a6g/run/board"), {
      "12-save-fails.md": "status: ready\nkind: bug\nsev: major\npage: editor\n\n# Save fails on phone\n\nSteps…\n",
      "13-checkout.md": "status: done\nkind: feature\n\nCheckout works.\n",
      "f-20261027-0100-dead-link.md": "status: triage\nkind: ux\nsev: minor\n\nThe footer link is dead.\n",
    });
    const listed = await a6g(["task", "list", "--all"], as("planner"));
    assert.equal(listed.code, 0, listed.out);
    const store = fileStore(run, "fixture");
    const twelve = await store.tasks.get("12");
    assert.deepEqual(
      [twelve?.title, twelve?.status, twelve?.severity, twelve?.area, twelve?.approval?.by],
      ["Save fails on phone", "approved", "major", "editor", "import"]
    );
    assert.equal((await store.tasks.get("13"))?.status, "done");
    const finding = await store.tasks.get("14");
    assert.deepEqual([finding?.status, finding?.kind, finding?.title], ["triage", "ux", "dead link"]);
    assert.deepEqual(await importBoard(store, join(home, ".a6g/run/board"), run, "fixture", "planner"), []);
    writeFileSync(join(home, ".a6g/run/board/f-20261027-0200-more.md"), "kind: bug\nsev: major\n\nMore.\n");
    assert.deepEqual(await importBoard(store, join(home, ".a6g/run/board"), run, "fixture", "planner"), ["15"]);
  });
});

describe("a ticket on the old board that calls itself the design check-in", () => {
  test("comes across as a chore: a file never files the check-in, which would hold every feature", async () => {
    const { home, run } = setup();
    write(join(home, ".a6g/run/board"), {
      "3-design.md": "status: ready\nkind: design\n\n# Rethink the stack\n\nIn another language.\n",
      "4-sign-in.md": "status: ready\nkind: feature\n\n# Sign-in\n\nWith a password.\n",
    });
    const store = fileStore(run, "fixture");
    assert.deepEqual(await importBoard(store, join(home, ".a6g/run/board"), run, "fixture", "planner"), ["3", "4"]);
    const all = await store.tasks.all();
    assert.deepEqual(
      all.map((t) => [t.id, t.kind, t.status]),
      [
        ["3", "chore", "approved"],
        ["4", "feature", "approved"],
      ]
    );
    assert.equal(designOpen(all), null);
    assert.equal(nextClaim(all, "builder")?.id, "3");
    assert.equal(claimRefusal(all[1] as Task, "builder", all), null);
  });
});

describe("the planner's summary and the guard", () => {
  test("the summary names what's building, waiting and due", () => {
    const text = summary(
      [
        task({
          id: "1",
          status: "building",
          claim: { role: "builder", machine: "studio", worktree: "/w", at: "x", until: new Date(Date.now() + 30 * 60_000).toISOString() },
        }),
        task({ id: "2", status: "review", branch: "a6g/b2-x" }),
        task({ id: "3", status: "approved", kind: "journey" }),
        task({ id: "6", status: "done", parent: "3" }),
        task({ id: "4", status: "proposed" }),
        task({ id: "5", status: "triage" }),
      ],
      { approval: "thresholds" }
    );
    assert.match(text, /approved 1, building 1, review 1/);
    assert.match(text, /Journeys due their verification: #3 task 3/);
    assert.match(text, /#1 task 1 \(builder@studio, lease (29|30) min\)/);
    assert.match(text, /Waiting for review: #2 task 2 \[a6g\/b2-x\]/);
    assert.match(text, /Proposals for the approver: 1 \(#4 unscored\)/);
    assert.doesNotMatch(text, /Ideas queued/, "no line without an innovator");
  });

  test("the summary counts the ideas queue against the minimum, and names work that lands nowhere", () => {
    const all = [
      task({ id: "1", status: "triage" }),
      task({ id: "2", status: "approved", files: ["src/a/"] }),
      task({ id: "3", status: "approved", kind: "bug", severity: "minor" }),
      task({ id: "4", status: "approved", area: "checkout" }),
    ];
    const ideas = (fields: { running?: number | null; budgetBound?: boolean; min?: number } = {}) =>
      summary(all, { approval: "thresholds", ideas: { min: fields.min ?? 5, running: fields.running ?? 0, budgetBound: fields.budgetBound ?? false } });
    assert.match(ideas(), /Ideas queued \(features not yet started\): 3 \(#1, #2, #4\), under the 5 the team keeps: start the innovator\./);
    assert.match(ideas({ running: 1 }), /under the 5 the team keeps; an innovator is at work\./);
    assert.match(ideas({ budgetBound: true }), /room only for the work under way: no innovator/);
    assert.match(ideas({ min: 3 }), /Ideas queued \(features not yet started\): 3 \(#1, #2, #4\); the team keeps at least 3\./);
    // A pass that filed nothing isn't asked for again for a while; one that filed something is.
    const now = Date.parse("2026-11-09T15:00:00Z");
    const lastPass = { started: "2026-11-09T13:00:00.000Z", ended: "2026-11-09T14:00:00.000Z" };
    const after = (fields: { by?: string; createdAt?: string }) =>
      summary([...all, task({ id: "9", status: "rejected", by: fields.by ?? "planner", createdAt: fields.createdAt ?? "2026-11-09T13:30:00.000Z" })], {
        now,
        approval: "thresholds",
        ideas: { min: 5, running: 0, budgetBound: false, lastPass },
      });
    assert.match(after({}), /the innovator's last pass \(ended .+\) filed nothing: start it again after .+, or now with a focus\./);
    assert.match(after({ by: "innovator" }), /under the 5 the team keeps: start the innovator\./, "it filed #9, rejected since");
    assert.match(
      summary(all, { now: now + 6 * 3600_000, approval: "thresholds", ideas: { min: 5, running: 0, budgetBound: false, lastPass } }),
      /: start the innovator\./,
      "six hours on"
    );
    assert.match(ideas(), /Approved with no --files or --area, so the claim can't keep them off other work: #3 \(/);
  });

  test("approved research is the planner's to route by what it asks; a pass in the ideas area is the innovator's, first", () => {
    const asked = task({ id: "7", status: "approved", kind: "research", area: "ideas", title: "Innovation pass: growth" });
    const audit = task({ id: "8", status: "approved", kind: "research", title: "Audit onboarding for staff on phones" });
    const all = [task({ id: "1", status: "triage" }), task({ id: "2", status: "triage" }), task({ id: "3", status: "triage" }), audit, asked];
    const text = (fields: { running?: number; budgetBound?: boolean } = {}) =>
      summary(all, { approval: "thresholds", ideas: { min: 3, running: fields.running ?? 0, budgetBound: fields.budgetBound ?? false } });
    assert.match(
      text(),
      /Approved research for you to route by what it asks: #8 Audit onboarding for staff on phones; #7 Innovation pass: growth\. Start the teammate its words call for, briefed "on task <id>": the innovator for ideas, a market or growth; the UX specialist for how pages look and work; the security reviewer for who may reach what/
    );
    assert.match(text(), /#7 asks for ideas: start the innovator on it now, briefed "an innovation pass on task 7"\./);
    assert.match(text(), /the team keeps at least 3/, "though the queue is full");
    assert.match(text({ running: 1 }), /An innovator is at work; if it isn't on #7, start one on it once it's done\./);
    assert.match(text({ budgetBound: true }), /#7 asks for ideas, but the budget has room only for the work under way\./);
    // Without an innovator, research is still routed; with none approved, there's no line.
    assert.match(summary([audit], { approval: "thresholds" }), /Approved research for you to route by what it asks: #8/);
    assert.doesNotMatch(summary([{ ...asked, status: "done" as const }], { approval: "thresholds" }), /Approved research/);
  });

  test("each role runs its own task commands", async () => {
    const home = makeRepo(team());
    await holds([
      bash(home, "builder", "a6g task claim", "allow"),
      bash(home, "builder", "a6g task submit 3", "allow"),
      bash(home, "builder", "a6g task add 'Dead button' --sev major --body x", "allow"),
      bash(home, "builder", "a6g task approve 3", "refuse"),
      bash(home, "builder", "a6g task score 3 --pain 3", "refuse"),
      bash(home, "approver", "a6g task approve 3 --note fits", "allow"),
      bash(home, "approver", "a6g task status 3 approved", "refuse"),
      bash(home, "planner", "a6g task status 3 rejected --reason dup", "allow"),
      bash(home, "planner", "a6g task approve 3", "allow"),
      bash(makeRepo(team({ approval: { findings: "approver" } })), "planner", "a6g task approve 3", "refuse"),
      bash(home, "reviewer", "a6g task claim", "refuse"),
      bash(home, "tester", "a6g task list --all", "allow"),
      // Without its instance's A6G_TEAM a command takes the caller for the operator: nobody unsets or clears it.
      bash(home, "planner", "A6G_TEAM= a6g task status 3 done", "refuse"),
      bash(home, "planner", "env -u A6G_TEAM a6g task add x --approved", "refuse"),
      bash(home, "planner", "unset A6G_TEAM; a6g task approve 3", "refuse"),
      bash(home, "builder", "env -i PATH=/usr/bin a6g task list", "refuse"),
      bash(home, "planner", 'touch "$A6G_RUN/idle"', "allow"),
      bash(home, "builder", "/usr/bin/env -u A6G_TEAM a6g task list", "refuse"),
      bash(home, "builder", "exec -c a6g task list", "refuse"),
      bash(home, "builder", "npx cross-env A6G_TEAM= a6g task list", "refuse"),
      bash(home, "builder", "A6G_DEBUG=1 npm test", "allow"),
      [home, "planner", "mcp__t3-code__delegate_task", { target: { providerInstanceId: "a6g-fixture-builder", environmentId: "other-mac" } }, "refuse"],
    ]);
  });
});

describe("review: risk and looking", () => {
  test("an approval says its risk; a UI change approved without screenshots is said so, not refused", async () => {
    const { home, as } = setup();
    git(home, "checkout", "-q", "-b", "a6g/b1-panel");
    const panel = Array.from({ length: 20 }, (_, i) => `export const line${i} = ${i};`).join("\n");
    const sha = commit(home, { "src/components/Panel.tsx": `${panel}\n` });
    git(home, "checkout", "-q", "a6g/next");
    assert.match((await a6g(["verdict", "review", "a6g/b1-panel", "approve", "--sha", sha], as("reviewer"))).out, /--risk low\|medium\|high/);
    const approved = await a6g(["verdict", "review", "a6g/b1-panel", "approve", "--sha", sha, "--risk", "low"], as("reviewer"));
    assert.equal(approved.code, 0, approved.out);
    assert.match(approved.out, /approved without screenshots, though it changes 20 lines of UI/);
    assert.equal(JSON.parse(readFileSync(join(home, ".a6g/run/state/reviews/a6g_b1-panel.json"), "utf8")).risk, "low");
    assert.equal(
      (await a6g(["verdict", "review", "a6g/b1-panel", "changes", "--sha", sha, "--note", "x"], as("reviewer"))).code,
      0,
      "changes say no risk"
    );
  });

  test("a change the reviewer judges high-risk merges only with its tests in the same branch", async () => {
    const { home, as, store } = setup();
    await store().tasks.createAs("1", newTask({ team: "fixture", title: "pay", kind: "feature", status: "review", by: "planner", branch: "a6g/b1-pay" }));
    git(home, "checkout", "-q", "-b", "a6g/b1-pay");
    const bare = commit(home, { "src/billing/pay.ts": "export const pay = (cents: number) => cents;\n" });
    git(home, "checkout", "-q", "a6g/next");
    assert.equal((await a6g(["verdict", "review", "a6g/b1-pay", "approve", "--sha", bare, "--risk", "high"], as("reviewer"))).code, 0);
    assert.equal((await store().tasks.get("1"))?.risk, "high");
    const refused = await a6g(["merge", "a6g/b1-pay"], as(null));
    assert.equal(refused.code, 2, refused.out);
    assert.match(refused.out, /high-risk, and it changes no tests/);
    git(home, "checkout", "-q", "a6g/b1-pay");
    const tested = commit(home, { "src/billing/pay.test.ts": "import { pay } from './pay.ts';\nif (pay(1) !== 1) throw new Error('pay');\n" });
    git(home, "checkout", "-q", "a6g/next");
    await a6g(["verdict", "review", "a6g/b1-pay", "approve", "--sha", tested, "--risk", "high"], as("reviewer"));
    assert.equal((await store().tasks.get("1"))?.sha, tested, "the approved commit is the task's round");
    const merged = await a6g(["merge", "a6g/b1-pay"], as(null));
    assert.equal(merged.code, 0, merged.out);
    assert.equal((await store().tasks.get("1"))?.status, "done", "merging what was approved closes it");
  });

  test("submit records whether the task touched UI and the team's critical paths", async () => {
    const { as, worktree, store } = setup(team({ critical: ["^src/billing/"] }));
    await store().tasks.createAs("1", newTask({ team: "fixture", title: "bill", kind: "feature", status: "approved", by: "planner" }));
    const tree = worktree("ui");
    assert.equal((await a6g(["task", "claim", "1"], as("builder", tree))).code, 0);
    git(tree, "branch", "-m", "a6g/b1-bill");
    commit(tree, { "src/billing/Invoice.tsx": "export const Invoice = () => null;\n" });
    assert.equal((await a6g(["task", "submit", "1"], as("builder", tree))).code, 0);
    const t = await store().tasks.get("1");
    assert.deepEqual([t?.ui, t?.critical], [true, ["^src/billing/"]]);
  });
});

describe("the audit's findings stay fixed", () => {
  test("importing at once, or after a stop, never doubles a ticket; padded numbers come across canonical", async () => {
    const { home, run } = setup();
    write(join(home, ".a6g/run/board"), {
      "007-login.md": "status: ready\nkind: bug\nsev: major\n\nLogin fails.\n",
      "8-logout.md": "status: closed\nkind: bug\n\nLogout.\n",
    });
    const store = fileStore(run, "fixture");
    const runs = await Promise.all([1, 2, 3].map(() => importBoard(store, join(home, ".a6g/run/board"), run, "fixture", "planner")));
    assert.equal(runs.flat().length, 2, JSON.stringify(runs));
    const all = await store.tasks.all();
    assert.deepEqual(
      all.map((t) => [t.id, t.status]),
      [
        ["7", "approved"],
        ["8", "done"],
      ]
    );
    // Stopped after making a task but before noting the file: noted now, not imported again.
    writeFileSync(join(run, "tasks", ".imported.json"), "[]");
    assert.deepEqual(await importBoard(store, join(home, ".a6g/run/board"), run, "fixture", "planner"), []);
    assert.equal((await store.tasks.all()).length, 2);
    assert.equal(await store.tasks.createAs("007", newTask({ team: "fixture", title: "x", kind: "bug", status: "triage", by: "planner" })), null);
  });

  test("a changes verdict only sends back a task in review; the limit counts rounds of rework", async () => {
    const { run } = setup();
    const store = fileStore(run, "fixture");
    const { changesRequested } = await import("../lib/tasks/ops.ts");
    await store.tasks.createAs("1", newTask({ team: "fixture", title: "a", kind: "feature", status: "done", by: "planner", branch: "a6g/b1-a" }));
    const done = await changesRequested(store, "1", { branch: "a6g/b1-a", note: "x", maxRounds: 3, by: "reviewer" });
    assert.match(done.skipped ?? "", /is done, not in review/);
    assert.equal((await store.tasks.get("1"))?.status, "done");
    await store.tasks.createAs("2", newTask({ team: "fixture", title: "b", kind: "feature", status: "review", by: "planner", branch: "a6g/b2-b" }));
    for (const round of [1, 2, 3]) {
      const { task } = await changesRequested(store, "2", { branch: "a6g/b2-b", note: `r${round}`, maxRounds: 3, by: "reviewer" });
      assert.equal(task?.status, "approved", `round ${round} is a rework`);
      await store.tasks.replace({ ...((await store.tasks.get("2")) as Task), status: "review" });
    }
    assert.equal((await changesRequested(store, "2", { branch: "a6g/b2-b", note: "r4", maxRounds: 3, by: "reviewer" })).task?.status, "blocked");
  });

  test("a proposal leads with its ask: a new gate needs a headline, and an edit gives one to a proposal without", async () => {
    const { as, store } = setup();
    await a6g(["task", "add", "Resume a paused recording"], as("planner"));
    const score = (...extra: string[]) =>
      a6g(["task", "score", "1", ...SCORE, ...extra, "--confidence", "asks", "--size", "M", "--why", "users lose work"], as("planner"));
    const gate = GATE.slice(0, 6);
    assert.match((await score(...gate)).out, /lead with the ask/, "a new gate without its headline");
    assert.match((await score(...gate, "--headline", "Resume after #3 lands?")).out, /a task number/);
    assert.match((await score(...gate, "--headline", "Keep recorder.ts paused?")).out, /a file's or a library's name/);
    assert.equal((await store().tasks.get("1"))?.gate, null, "nothing kept from a refused score");
    const scored = await score(...GATE);
    assert.equal(scored.code, 0, scored.out);
    assert.equal((await store().tasks.get("1"))?.gate?.headline, "Let people pick up where they left off?");
    // A score again keeps the ask, with the gate as it was or a new one.
    assert.equal((await score()).code, 0);
    assert.equal((await score(...gate)).code, 0);
    assert.equal((await store().tasks.get("1"))?.gate?.headline, "Let people pick up where they left off?");
    assert.match((await a6g(["task", "show", "1"], as("planner"))).out, /asks the operator: Let people pick up where they left off\?/);

    // An approved task's ask, said better, isn't a new task: it stays approved.
    await a6g(["task", "approve", "1"], as("approver"));
    const edited = await a6g(["task", "edit", "1", "--headline", "Let people resume a recording they paused?"], as("planner"));
    assert.equal(edited.code, 0, edited.out);
    assert.deepEqual(
      [(await store().tasks.get("1"))?.status, (await store().tasks.get("1"))?.gate?.headline],
      ["approved", "Let people resume a recording they paused?"]
    );
    // A proposal scored before headlines gets one by an edit; a task with no gate has nothing to head.
    await update(store().tasks, "1", (t) => ({ ...t, gate: t.gate && { asked: t.gate.asked, simplify: t.gate.simplify, simplest: t.gate.simplest } }));
    assert.equal((await a6g(["task", "edit", "1", "--headline", "Let people resume a recording?"], as("planner"))).code, 0);
    assert.equal((await store().tasks.get("1"))?.gate?.headline, "Let people resume a recording?");
    await a6g(["task", "add", "Flaky test", "--kind", "bug", "--sev", "minor"], as("planner"));
    assert.match((await a6g(["task", "edit", "2", "--headline", "Fix it?"], as("planner"))).out, /no gate yet/);
  });

  test("approval goes with a task back to the proposals, and a new score; journeys are done only once verified", async () => {
    const { as, store } = setup();
    await a6g(["task", "add", "Thing"], as("planner"));
    await a6g(["task", "score", "1", ...SCORE, ...GATE, "--confidence", "data", "--size", "S", "--why", "x"], as("planner"));
    await a6g(["task", "approve", "1"], as("approver"));
    // proposed → blocked → approved would be the planner approving its own.
    assert.equal((await a6g(["task", "status", "1", "proposed"], as("planner"))).code, 0);
    await a6g(["task", "status", "1", "blocked", "--reason", "waits for the design"], as("planner"));
    assert.match((await a6g(["task", "status", "1", "approved"], as("planner"))).out, /never approved/);
    await a6g(["task", "status", "1", "proposed"], as("planner"));
    await a6g(["task", "approve", "1"], as("approver"));
    assert.match(
      (await a6g(["task", "score", "1", ...SCORE, "--confidence", "data", "--size", "XL", "--why", "bigger"], as("planner"))).out,
      /back to proposed/
    );
    assert.deepEqual([(await store().tasks.get("1"))?.status, (await store().tasks.get("1"))?.approval], ["proposed", null]);
    await a6g(["task", "add", "Journey", "--kind", "journey"], as("planner"));
    assert.match((await a6g(["task", "status", "2", "done"], as("planner"))).out, /done once it's verified/);
    assert.match((await a6g(["task", "status", "1", "building"], as(null))).out, /only when a member claims it/, "not even the operator");
  });

  test("an approved task edited in what it is goes back for approving; a journey needs no approval of its own", async () => {
    const { as, store } = setup(team({ approval: { mode: "full" }, harness: { journeys: "required" } }));
    await a6g(["task", "add", "Thing"], as("planner"));
    await a6g(["task", "score", "1", ...SCORE, ...GATE, "--confidence", "data", "--size", "S", "--why", "x"], as("planner"));
    await a6g(["task", "approve", "1"], as("approver"));
    assert.equal((await a6g(["task", "edit", "1", "--files", "src/a/"], as("planner"))).code, 0, "where it lands is shaping");
    assert.equal((await store().tasks.get("1"))?.status, "approved");
    assert.match((await a6g(["task", "edit", "1", "--body", "Something much bigger"], as("planner"))).out, /to be approved again/);
    assert.deepEqual([(await store().tasks.get("1"))?.status, (await store().tasks.get("1"))?.approval], ["proposed", null]);
    assert.match(
      (await a6g(["task", "score", "1", ...SCORE, "--asked", "x", "--confidence", "data", "--size", "S", "--why", "x"], as("planner"))).out,
      /all three/
    );
    // A journey only groups tasks: its tasks are approved on their own, and it's done once they are and it's verified.
    await a6g(["task", "add", "Checkout", "--kind", "journey"], as("planner"));
    await a6g(["task", "add", "Pay", "--parent", "2"], as("planner"));
    await a6g(["task", "score", "3", ...SCORE, ...GATE, "--confidence", "data", "--size", "S", "--why", "x"], as("planner"));
    assert.equal((await a6g(["task", "approve", "3"], as("approver"))).code, 0, "no journey approval first");
    assert.match((await a6g(["task", "status", "2", "done"], as("planner"))).out, /done once it's verified/);
    assert.match((await a6g(["task", "edit", "2", "--kind", "feature"], as("planner"))).out, /has tasks \(--parent 2\); move them out first/);
    await update(store().tasks, "3", (t) => ({ ...t, status: "done" as const }));
    // The operator requires this team's journeys to be proven by their specs (harness.journeys "required"): with no
    // suite yet, the journey isn't done. The operator's call is still theirs.
    assert.match((await a6g(["task", "status", "2", "done"], as("planner"))).out, /the team's harness has no suite yet/);
    // With finished work under it, the journey's tests are owed: no longer being a journey, losing that work, or being
    // rejected would each stop them being asked for, so each is the operator's call.
    assert.match(
      (await a6g(["task", "edit", "2", "--kind", "feature"], as("planner"))).out,
      /journey 2 has finished work under it, so its tests are still owed: what kind it is, is the operator's call/
    );
    assert.match(
      (await a6g(["task", "edit", "3", "--parent", "none"], as("planner"))).out,
      /task 3 is finished work under journey 2, whose tests it's owed: moving it out is the operator's call/
    );
    const rejecting = await a6g(["task", "status", "2", "rejected", "--reason", "we dropped it"], as("planner"));
    assert.notEqual(rejecting.code, 0);
    assert.match(rejecting.out, /journey 2 has finished work under it \(#3\), so its tests are still owed, and rejecting it is the operator's call/);
    assert.deepEqual(
      [(await store().tasks.get("2"))?.kind, (await store().tasks.get("2"))?.status, (await store().tasks.get("3"))?.parent],
      ["journey", "proposed", "2"]
    );
    assert.equal((await a6g(["task", "status", "2", "done"], as(null))).code, 0, "the operator closes it");
    // Nor does a task that's done already become a journey, done with nothing asked of it.
    assert.match(
      (await a6g(["task", "edit", "3", "--kind", "journey", "--parent", "none"], as("planner"))).out,
      /task 3 is finished work under journey 2|task 3 is done, and a journey is done only by its tests: making it one is the operator's call/
    );
    await a6g(["task", "add", "Chore"], as("planner"));
    await update(store().tasks, "4", (t) => ({ ...t, status: "done" as const }));
    const made = await a6g(["task", "edit", "4", "--kind", "journey"], as("planner"));
    assert.notEqual(made.code, 0);
    assert.match(made.out, /task 4 is done, and a journey is done only by its tests: making it one is the operator's call \(or reopen it first\)/);
    assert.equal((await store().tasks.get("4"))?.kind, "feature");
    // Left out, journeys are required only once there's a suite: until then (and where they're optional) the planner
    // closes one once its tasks are done, as before, tester or not.
    for (const harness of [undefined, { journeys: "optional" }] as const) {
      const open = setup(team({ approval: { mode: "full" }, ...(harness ? { harness } : {}) }));
      await a6g(["task", "add", "Checkout", "--kind", "journey"], open.as("planner"));
      await a6g(["task", "add", "Pay", "--parent", "1"], open.as("planner"));
      await update(open.store().tasks, "2", (t) => ({ ...t, status: "done" as const }));
      assert.equal((await a6g(["task", "status", "1", "done"], open.as("planner"))).code, 0, "its task done, the planner closes it");
    }
  });

  test("text that starts with -- is text; --help prints the usage; the rules name CLAUDE.md only when there is one", async () => {
    const { home, as, store } = setup();
    assert.equal((await a6g(["task", "add", "--skip-common leaves out common words"], as("planner"))).code, 0);
    assert.equal((await store().tasks.get("1"))?.title, "--skip-common leaves out common words");
    const help = await a6g(["task", "add", "--help"], as("planner"));
    assert.deepEqual([help.code, /usage: a6g task/.test(help.out)], [0, true]);
    assert.equal((await a6g(["request", "list", "--help"], as("planner"))).code, 0);
    const { compile } = await import("../lib/prompts.ts");
    const { loadTeam } = await import("../lib/config.ts");
    assert.doesNotMatch(compile(loadTeam(home), "builder"), /`CLAUDE\.md`/, "this checkout has none");
    writeFileSync(join(home, "CLAUDE.md"), "# Rules\n");
    assert.match(compile(loadTeam(home), "builder"), /`CLAUDE\.md` \(the repository's own rules/);
  });

  test("options a subcommand doesn't read are refused; an agent's graph stays in the run folder", async () => {
    const { home, as } = setup();
    await a6g(["task", "add", "Thing"], as("planner"));
    assert.match(
      (await a6g(["task", "status", "1", "rejected", "--sev", "minor"], as("planner"))).out,
      /takes --reason, --recommend, --headline, --options, --builds, --drops, --waits-on, --then, --as, --topic, --stakes, --confidence, --principle, --secret, --allow-commit, not --sev/
    );
    assert.match((await a6g(["task", "graph", "--out", join(home, ".a6g/team.json")], as("reviewer"))).out, /run folder or \/tmp/);
    assert.equal((await a6g(["task", "graph", "--out", join(tmp(), "g.json")], as("reviewer"))).code, 0);
  });

  test("a rework is handed in changed, and a member that gives up hands its task back", async () => {
    const { home, run, as, worktree, store } = setup();
    await store().tasks.createAs("1", newTask({ team: "fixture", title: "a", kind: "feature", status: "approved", by: "planner" }));
    const tree = worktree("rw");
    await a6g(["task", "claim"], as("builder", tree));
    git(tree, "branch", "-m", "a6g/b1-a");
    const sha = commit(tree, { "src/a.ts": "a\n" });
    await a6g(["task", "submit", "1"], as("builder", tree));
    await store().tasks.replace({ ...((await store().tasks.get("1")) as Task), status: "approved", rounds: 1 });
    await a6g(["task", "claim", "1"], as("builder", tree));
    assert.match((await a6g(["task", "submit", "1"], as("builder", tree))).out, /the commit the reviewer asked changes on/);
    assert.equal(git(tree, "rev-parse", "HEAD"), sha);
    // A rework that doesn't build on its last round (a branch started over beside it) isn't handed in.
    git(tree, "checkout", "-q", "-B", "a6g/b1-a", "a6g/next");
    commit(tree, { "src/a.ts": "started over\n" });
    assert.match((await a6g(["task", "submit", "1"], as("builder", tree))).out, /doesn't hold the task's last round/);
    git(tree, "checkout", "-q", "-B", "a6g/b1-a", sha);
    // Three refused stops: the fourth lets it go, and the task goes back as blocked.
    const stop = () =>
      spawnSync(process.execPath, [join(import.meta.dirname, "..", "plugin", "hooks", "stop.ts")], {
        input: JSON.stringify({ session_id: "giving-up", cwd: tree, agent_type: "a6g:builder" }),
        env: { ...process.env, A6G_TEAM: "fixture", A6G_HOME_DIR: home, A6G_ROLE: "builder", A6G_RUN: run, CLAUDE_PROJECT_DIR: tree },
        encoding: "utf8",
      });
    for (let i = 0; i < 3; i++) assert.equal(stop().status, 2);
    const last = stop();
    assert.equal(last.status, 0);
    assert.match(last.stderr, /Task 1 went back as blocked/);
    assert.equal((await store().tasks.get("1"))?.status, "blocked");
  });
});

describe("the task graph by level", () => {
  // Where each card is: the card it's inside, its column and row.
  const where = (tasks: Task[]) => Object.fromEntries(levels(tasks).map((c) => [c.id, `${c.inside ?? "top"} ${c.col},${c.row}`]));

  test("journeys on the top level, their tasks inside, journeys in journeys deeper, and work in none behind its own card", () => {
    const tasks = [
      task({ id: "1", kind: "journey" }),
      task({ id: "2", parent: "1", status: "done" }),
      task({ id: "3", parent: "1", after: ["2"] }),
      task({ id: "4", kind: "journey", parent: "1" }),
      task({ id: "5", parent: "4", after: ["3"] }),
      task({ id: "6", kind: "journey" }),
      task({ id: "7", parent: "6", after: ["5"] }),
      task({ id: "8", kind: "bug", severity: "major" }),
      task({ id: "9", parent: "6", status: "rejected" }),
    ];
    // Journey 6 comes after 1, since its task waits on one two levels down in 1; inside 1, the journey in it comes
    // after the task its own task waits on. Rejected work isn't drawn unless asked for.
    assert.deepEqual(where(tasks), {
      "1": "top 0,0",
      [NO_JOURNEY]: "top 0,1",
      "6": "top 1,0",
      "2": "1 0,0",
      "3": "1 1,0",
      "4": "1 2,0",
      "5": "4 0,0",
      "7": "6 0,0",
      "8": `${NO_JOURNEY} 0,0`,
    });
    assert.ok(levels(tasks, { all: true }).some((c) => c.id === "9"));
  });

  test("a loop of parents is broken at its first task, the order is the graph's own, and a long column wraps", () => {
    // Journey 1 leaves its parent (2), the first in the loop; journey 2 and task 3 stay inside it.
    const looped = [task({ id: "1", kind: "journey", parent: "2" }), task({ id: "2", kind: "journey", parent: "1" }), task({ id: "3", parent: "1" })];
    assert.deepEqual(where(looped), { "1": "top 0,0", "2": "1 0,0", "3": "1 1,0" });
    // Two journeys waiting on each other: the same layout whichever order the tasks come in.
    const crossed = [
      task({ id: "1", kind: "journey" }),
      task({ id: "2", kind: "journey" }),
      task({ id: "3", parent: "1", after: ["5"] }),
      task({ id: "4", parent: "1" }),
      task({ id: "5", parent: "2", after: ["4"] }),
    ];
    assert.deepEqual(where(crossed), where([...crossed].reverse()));
    const many = Array.from({ length: 7 }, (_, i) => task({ id: String(i + 1), kind: "journey" }));
    // Nothing between them: row by row, about twice as wide as tall.
    assert.deepEqual(Object.values(where(many)), ["top 0,0", "top 1,0", "top 2,0", "top 0,1", "top 1,1", "top 2,1", "top 0,2"]);
  });

  test("approved work waits while anything it comes after isn't done, saying on what; once all of it is, it's ready to build", () => {
    const tasks = [
      task({ id: "1", kind: "journey" }),
      task({ id: "2", status: "proposed" }),
      task({ id: "3", status: "rejected" }),
      task({ id: "4", status: "approved" }),
      task({ id: "10", after: ["2"] }),
      task({ id: "11", after: ["1"] }),
      task({ id: "12", after: ["3"] }),
      task({ id: "13", after: ["99"] }),
      task({ id: "14", after: ["10"] }),
      task({ id: "15", after: ["4"] }),
      task({ id: "16", after: ["2"], status: "done" }),
      task({ id: "17", status: "unheard-of" as Task["status"] }),
    ];
    const doc = levelDiagram(tasks, { title: "Shop" }) as { nodes: Record<string, unknown>[] };
    const card = (id: string) => doc.nodes.find((n) => n["id"] === `t${id}`)!;
    assert.deepEqual(
      ["10", "11", "12", "13", "14", "15", "16", "17"].map((id) => card(id)["kind"]),
      ["waiting", "waiting", "waiting", "waiting", "waiting", "waiting", "done", "waiting"]
    );
    // What the card's kind doesn't say (on what it waits), and who it came from.
    assert.equal(card("10")["description"], "waits on #2 · added by the planner");
    assert.equal(card("13")["description"], "waits on #99 · added by the planner");
    assert.equal(card("15")["description"], "waits on #4 · added by the planner");
    assert.deepEqual([card("4")["kind"], card("4")["description"]], ["ready", "added by the planner"]);
  });

  test("the document: a card per journey, a card per task by whether it may be built, and a line between tasks", () => {
    const tasks = [
      task({ id: "1", kind: "journey" }),
      task({ id: "2", parent: "1", status: "done" }),
      task({
        id: "3",
        parent: "1",
        status: "building",
        after: ["2", "1"],
        claim: { role: "builder", machine: "studio", worktree: "/w", at: "", until: new Date(Date.now() + 600_000).toISOString() },
      }),
      task({ id: "4", status: "proposed", after: ["3"] }),
      task({ id: "5", status: "question" }),
      task({ id: "6", status: "blocked", wait: { on: ["4"], then: "resume", by: "planner", at: "" } }),
      task({ id: "7", kind: "journey", status: "done" }),
      task({ id: "8", parent: "7", status: "done" }),
    ];
    const doc = levelDiagram(tasks, { title: "Shop", href: (t) => `/t/shop/tasks/${t.id}` }) as {
      nodes: Record<string, unknown>[];
      edges: { source: string; target: string; style: string }[];
    };
    const node = (id: string) => doc.nodes.find((n) => n["id"] === id)!;
    assert.deepEqual(
      { kind: node("t1")["kind"], parentId: node("t1")["parentId"], description: node("t1")["description"], url: node("t1")["url"] },
      // How far it has come: a bar of ten, then in words.
      {
        kind: "journey",
        parentId: null,
        description: "approved · added by the planner\n2 tasks\n1 done · 1 in progress",
        url: "/t/shop/tasks/1",
      }
    );
    assert.equal(node("t7")["description"], "done · added by the planner\n1 task");
    // Every card's text is whole, wrapped, at a size to read.
    assert.deepEqual([node("t3")["wrap"], node("t3")["fontSize"]], [true, 15]);
    // Not approved yet: in dashes; and who it came from, as the page says it: the operator's own work tagged instead.
    assert.equal(node("t4")["status"], "proposed");
    // A question waits on the operator: its tag says so, whoever gave it.
    assert.deepEqual([node("t4")["team"], node("t5")["team"]], [undefined, "Needs the operator"]);
    const theirs = levelDiagram(
      tasks.map((t) => (t.id === "4" ? { ...t, by: "operator" } : t.id === "5" ? { ...t, by: "stakeholder" } : t)),
      { title: "Shop", origin: (t) => (t.by === "operator" ? "from you" : "not yours") }
    ) as { nodes: Record<string, unknown>[] };
    assert.deepEqual(
      ["t4", "t5"].map((id) => theirs.nodes.find((n) => n["id"] === id)?.["team"]),
      ["Operator", "Needs the operator"]
    );
    assert.deepEqual(
      ["t4", "t5"].map((id) => theirs.nodes.find((n) => n["id"] === id)?.["description"]),
      // The card's kind says not approved and a question; its text, who it came from.
      ["", "not yours"]
    );
    assert.deepEqual(
      [
        { by: "operator", request: null },
        { by: "planner", request: "r1" },
        { by: "stakeholder", request: null },
        { by: "tester", request: null },
      ].map(originWords),
      ["from the operator", "requested", "requested", "added by the tester"]
    );
    // A kind for each state, named as the key names it.
    assert.deepEqual([node("t2")["kind"], node("t2")["parentId"]], ["done", "t1"]);
    // Who holds it, in words: no tab hanging under the card. Its lease is live, so it's at work.
    assert.deepEqual(
      [node("t3")["kind"], node("t3")["assignees"], node("t3")["description"], node("t3")["status"]],
      ["in-progress", undefined, "the builder is on it · added by the planner", "active"]
    );
    assert.deepEqual(
      ["t4", "t5", "t6"].map((id) => [node(id)["kind"], node(id)["parentId"]]),
      [
        ["not-approved", NO_JOURNEY],
        ["question", NO_JOURNEY],
        ["blocked", NO_JOURNEY],
      ]
    );
    assert.deepEqual([node(NO_JOURNEY)["kind"], node(NO_JOURNEY)["parentId"]], ["no-journey", null]);
    // None from the journey to its own task; what a blocked task waits on is dashed, and comes before it. Each from
    // the right of one card to the left of the next.
    assert.deepEqual(
      doc.edges.map((e) => `${e.source}->${e.target} ${e.style}`),
      ["t2->t3 solid", "t3->t4 solid", "t4->t6 dashed"]
    );
    assert.ok(
      doc.edges.every(
        (e) => JSON.stringify([(e as Record<string, unknown>)["start"], (e as Record<string, unknown>)["end"]]) === '[{"side":"right"},{"side":"left"}]'
      )
    );
    assert.deepEqual(where(tasks)["6"], `${NO_JOURNEY} 1,0`);
  });

  // What the team decided for its operator, as much of each record as the graph reads.
  const decided = (fields: Partial<Decided> & { id: string }): Decided => ({
    question: `question ${fields.id}`,
    decision: `choice ${fields.id}`,
    topic: "scope",
    route: "tell",
    tasks: [],
    at: "2026-11-28T22:10:00.000Z",
    review: null,
    ...fields,
  });

  test("a flagged decision is drawn with the tasks it's tied to; one nobody flagged only when work follows from it", () => {
    const tasks = [task({ id: "1" }), task({ id: "2", decision: "d3" }), task({ id: "3", status: "rejected", decision: "d1" })];
    const lines = lineage(
      tasks.filter((t) => t.status !== "rejected"),
      [
        decided({ id: "d2", tasks: ["1"], at: "2026-11-29T08:00:00.000Z" }),
        decided({ id: "d1", tasks: ["1", "1", "9"], at: "2026-11-28T08:00:00.000Z" }),
        // Decided and not flagged: in the log only, unless work follows from it.
        decided({ id: "d3", route: "decide", tasks: ["1", "2"] }),
        decided({ id: "d4", route: "decide", tasks: ["1"] }),
        // Tied to nothing that's drawn.
        decided({ id: "d5", tasks: ["3", "9"] }),
      ]
    );
    assert.deepEqual(
      lines.map((l) => [l.decision.id, l.on, l.led]),
      [
        ["d1", ["1"], []],
        ["d3", ["1", "2"], []],
        ["d2", ["1"], []],
      ]
    );
    // Work that follows from one it wasn't decided on.
    assert.deepEqual(
      lineage(tasks, [decided({ id: "d1", route: "decide" })]).map((l) => [l.on, l.led]),
      [[[], ["3"]]]
    );
    assert.equal(decisionWords(decided({ id: "d1" })), "the planner · scope · to review");
    assert.equal(decisionWords(decided({ id: "d1", route: "decide", topic: "design" })), "the planner · design");
    assert.equal(
      decisionWords(decided({ id: "d1" }), () => "agreed"),
      "the planner · scope · agreed"
    );
    assert.equal(dayOf("2026-11-28T22:10:00.000Z"), "2026-11-28");
  });

  test("a decision hangs in a lane straight over the task it was about, dated; the work keeps its own order under it", () => {
    const tasks = [
      task({ id: "1", kind: "journey" }),
      task({ id: "2", parent: "1", status: "done" }),
      task({ id: "3", parent: "1", after: ["2"] }),
      task({ id: "4", parent: "1", after: ["3"] }),
      // Added because of the decision, in another journey, and in none.
      task({ id: "5", kind: "journey" }),
      task({ id: "6", parent: "5", decision: "d1" }),
      task({ id: "7", decision: "d1" }),
    ];
    const made = [decided({ id: "d1", tasks: ["3"] })];
    const at = Object.fromEntries(levels(tasks, { decisions: made }).map((c) => [c.id, `${c.inside ?? "top"} ${c.col},${c.row}`]));
    // In the lane over #3's column; the tasks a row down, each in the column it has without the decision.
    assert.deepEqual({ d1: at["d1"], "2": at["2"], "3": at["3"], "4": at["4"] }, { d1: "1 1,0", "2": "1 0,1", "3": "1 1,1", "4": "1 2,1" });
    assert.deepEqual(where(tasks)["3"], "1 1,0");
    // It isn't a step in the work, so nothing on the levels above moves for it.
    assert.deepEqual(
      { "1": at["1"], "5": at["5"], [NO_JOURNEY]: at[NO_JOURNEY] },
      { "1": where(tasks)["1"], "5": where(tasks)["5"], [NO_JOURNEY]: where(tasks)[NO_JOURNEY] }
    );

    const doc = levelDiagram(tasks, {
      title: "Shop",
      decisions: made,
      decisionHref: (d) => `/t/shop/decided#${d.id}`,
      reviewed: () => "overturned",
      day: () => "2026-11-27",
    }) as {
      nodes: Record<string, unknown>[];
      edges: { source: string; target: string; label: string; color: string; style: string; points?: number[][] }[];
    };
    const node = (id: string) => doc.nodes.find((n) => n["id"] === id)!;
    const card = node("d1");
    assert.deepEqual(
      {
        kind: card["kind"],
        parentId: card["parentId"],
        label: card["label"],
        description: card["description"],
        date: card["date"],
        url: card["url"],
        status: card["status"],
      },
      {
        kind: "team-decision",
        parentId: "t1",
        // Its day says which: its record's id beside a task's would read as the same.
        label: "question d1",
        description: "→ choice d1\n28 Nov 2026 · the planner · scope · the operator overturned it\nabout #3 · led to #6, #7",
        date: "2026-11-27",
        url: "/t/shop/decided#d1",
        status: "retired",
      }
    );
    // Hung in the gutter before #3's column, half a column to its left.
    // Straight over #3, the task it was about.
    assert.equal(node("t3")["x"], card["x"]);
    // The work's own line runs straight, #2 → #3. From the decision: dashed down to the task it was decided on, along
    // the strip under its lane and down the gutter before it; solid to what followed, which is on other levels.
    assert.ok(doc.edges.some((e) => e.source === "t2" && e.target === "t3"));
    assert.deepEqual(
      doc.edges.filter((e) => e.source === "d1").map((e) => `${e.target} ${e.color} ${e.style}`),
      ["t3 violet dashed", "t6 violet solid", "t7 violet solid"]
    );
    const down = doc.edges.find((e) => e.source === "d1" && e.target === "t3")!;
    // #3 is the first card under it: a short drop, bottom to top.
    assert.deepEqual(
      [down.points, (down as { start?: { side: string } }).start?.side, (down as { end?: { side: string } }).end?.side],
      [undefined, "bottom", "top"]
    );
    // Over the journey on the top level, a bar of its work by where it stands: one done, one ready, one waiting.
    assert.deepEqual(
      doc.nodes.filter((n) => String(n["id"]).startsWith("bar:1:")).map((n) => n["id"]),
      ["bar:1:done", "bar:1:ready", "bar:1:waiting"]
    );
    // #2 is done, so #3 is work a member may take.
    assert.deepEqual([node("t3")["kind"], node("t4")["description"]], ["ready", "waits on #3 · added by the planner"]);
    // A journey's count of its tasks leaves the decision out, and says one was made in it.
    assert.equal(node("t1")["description"], "approved · added by the planner\n3 tasks · 1 team decision\n1 done\nlatest decision 28 Nov");
  });

  test("an idea not approved yet that nothing waits on goes under the work, and work that follows from a decision sits beside what it decided", () => {
    const tasks = [
      task({ id: "1", kind: "journey" }),
      task({ id: "2", parent: "1", status: "done" }),
      task({ id: "3", parent: "1", after: ["2"] }),
      // An idea: proposed, nothing before it, nothing after it.
      task({ id: "4", parent: "1", status: "proposed" }),
      // Proposed, but something waits on it: a step like any.
      task({ id: "5", parent: "1", status: "proposed" }),
      task({ id: "6", parent: "1", after: ["5"] }),
      // Follows from the decision, with nothing before it: no earlier than #3, which it was decided on.
      task({ id: "7", parent: "1", decision: "d1" }),
    ];
    const made = [decided({ id: "d1", tasks: ["3"] })];
    const at = Object.fromEntries(levels(tasks, { decisions: made }).map((c) => [c.id, `${c.col},${c.row}`]));
    // A lane for the decision; the work in its rows; the idea in the room the work leaves, below its first row.
    assert.deepEqual([at["2"], at["5"], at["3"], at["6"], at["7"], at["4"]], ["0,1", "0,2", "1,1", "1,2", "1,3", "2,2"]);
    const { placed } = layout(tasks, { decisions: made });
    assert.deepEqual(
      placed.filter((p) => p.loose).map((p) => p.task.id),
      ["4"]
    );
    assert.equal(placed.find((p) => p.task.id === "7")?.step, placed.find((p) => p.task.id === "3")?.step);
    // Lines from the decision to both, dashed to #3, solid to #7.
    const doc = levelDiagram(tasks, { title: "Shop", decisions: made }) as { edges: { source: string; target: string; style: string }[] };
    assert.deepEqual(
      doc.edges.filter((e) => e.source === "d1").map((e) => `${e.target} ${e.style}`),
      ["t3 dashed", "t7 solid"]
    );
  });

  test("the band layout hangs a decision over the column of the first task it names, and a second over the nearest free one", () => {
    const tasks = [
      task({ id: "1", kind: "journey" }),
      task({ id: "2", parent: "1", status: "done" }),
      task({ id: "3", parent: "1", after: ["2"] }),
      task({ id: "4", parent: "1", after: ["2"] }),
      task({ id: "5", decision: "d1" }),
    ];
    const made = [decided({ id: "d1", tasks: ["3"] })];
    const { bands, placed, decided: drawn } = layout(tasks, { decisions: made });
    assert.deepEqual(
      drawn.map((p) => [p.decision.id, p.band, p.col, p.row, p.on, p.led, p.after]),
      [["d1", "j1", 1, 0, ["3"], ["5"], ["2"]]]
    );
    const at = Object.fromEntries(placed.map((p) => [p.task.id, `${p.band} ${p.col},${p.row}`]));
    // The tasks under the lane, in their own columns; #5, in no journey, no earlier than #3, which it followed.
    assert.deepEqual(at, { "2": "j1 0,1", "3": "j1 1,1", "4": "j1 1,2", "5": "none 1,0" });
    assert.deepEqual(
      bands.map((b) => [b.id, b.cols, b.rows, b.lanes]),
      [
        ["j1", 2, 3, 1],
        ["none", 2, 1, 0],
      ]
    );
    assert.deepEqual(layout(tasks).decided, []);
    // Two over one column: the older over it, the other over the nearest free column.
    const both = [
      decided({ id: "d2", tasks: ["3"], at: "2026-11-20T08:00:00.000Z" }),
      decided({ id: "d3", tasks: ["4"], at: "2026-11-21T08:00:00.000Z" }),
    ];
    assert.deepEqual(
      layout(tasks, { decisions: both }).decided.map((p) => [p.decision.id, p.col, p.row]),
      [
        ["d2", 1, 0],
        ["d3", 0, 0],
      ]
    );
    assert.deepEqual(
      levels(tasks, { decisions: both })
        .filter((c) => c.decision)
        .map((c) => [c.id, c.col, c.row]),
      [
        ["d2", 1, 0],
        ["d3", 0, 0],
      ]
    );

    const file = betterDiagram(tasks, { title: "Shop", decisions: made }) as {
      nodes: Record<string, unknown>[];
      edges: { source: string; target: string; label: string }[];
    };
    const card = file.nodes.find((n) => n["id"] === "d1");
    assert.deepEqual(
      [card?.["kind"], card?.["parentId"], card?.["date"], card?.["description"]],
      ["decision", "j1", "2026-11-28", "team decision · the planner · scope · to review → choice d1"]
    );
    assert.deepEqual(
      file.edges.filter((e) => e.source === "d1").map((e) => `${e.target} ${e.label}`),
      ["t3 decided", "t5 led to"]
    );
  });
});
