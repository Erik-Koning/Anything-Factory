// Throwaway versions of a big bet and the operator's pick (a6g task prototype, lib/tasks/prototype.ts), and small
// findings built on one branch (a6g task group, lib/tasks/group.ts): the commands as each role runs them, in worktrees
// of their own, and what the merge queue does with their branches.
import { a6g, baseTeam, bash, commit, git, holds, makeRepo, tmp, write } from "./helpers.ts";
import assert from "node:assert/strict";
import { join } from "node:path";
import { describe, test } from "node:test";
import { fileStore } from "../lib/tasks/files.ts";
import { sharesWork } from "../lib/commands/prototype.ts";
import { builtWith, groupLabel, groupRefusal, leadOf, namesTask } from "../lib/tasks/group.ts";
import { branchFor, claimRefusal, newTask, nextClaim, type Task } from "../lib/tasks/model.ts";
import { closeMerged, summary } from "../lib/tasks/ops.ts";
import { awaitsPrototype, pickAnswer, type Prototype, prototypeLabel, thrownAway, versionNamed } from "../lib/tasks/prototype.ts";

const ROLES = { planner: {}, builder: { limit: 3 }, reviewer: { limit: 1 }, tester: { limit: 1, write: ["^e2e/"] } };
function setup(overrides: Record<string, unknown> = {}) {
  const home = makeRepo(baseTeam({ board: "tasks", tasks: { store: "files" }, roles: ROLES, ...overrides }));
  const run = tmp("a6g-run-");
  const as = (role: string | null, cwd = home) => ({
    cwd,
    env: role ? { A6G_HOME_DIR: home, A6G_TEAM: "fixture", A6G_ROLE: role, A6G_RUN: run } : { A6G_RUN: run },
  });
  const worktree = (): string => {
    const dir = join(tmp("a6g-worktree-"), "wt");
    git(home, "worktree", "add", "-q", "-b", `t3/${dir.split("/").at(-2)}`, dir, "a6g/next");
    return dir;
  };
  // As the reviewer approves a branch, and the merge queue merges it.
  const land = async (branch: string) => {
    const sha = git(home, "rev-parse", branch);
    const review = await a6g(["verdict", "review", branch, "approve", "--sha", sha, "--risk", "low", "--note", "ok"], as("reviewer"));
    assert.equal(review.code, 0, review.out);
    return a6g(["merge", branch], { cwd: home, env: { A6G_HOME_DIR: home, A6G_RUN: run } });
  };
  return { home, run, as, worktree, land, get: async (id: string) => (await fileStore(run, "fixture").tasks.get(id)) as Task };
}
const ok = async (ran: Promise<{ code: number | null; out: string }>): Promise<string> => {
  const { code, out } = await ran;
  assert.equal(code, 0, out);
  return out;
};
const refused = async (ran: Promise<{ code: number | null; out: string }>, why: RegExp): Promise<void> => {
  const { code, out } = await ran;
  assert.notEqual(code, 0, out);
  assert.match(out, why);
};
const task = (fields: Partial<Task> & { id: string }): Task => ({
  ...newTask({ team: "fixture", title: `task ${fields.id}`, kind: "bug", status: "approved", by: "planner", ...fields }),
  version: 1,
  ...fields,
});
const AT = "2026-12-01T10:00:00.000Z";
const LATER = "2026-12-01T11:00:00.000Z";
const bet = (fields: Partial<Prototype> = {}): Prototype => ({ want: 2, why: "how people order", by: "planner", at: AT, versions: [], ...fields });
const version = (n: number, handed = true) => ({
  n,
  idea: `idea ${n}`,
  branch: `a6g/b1-prototype-${n}`,
  at: AT,
  ...(handed ? { in: AT, sha: `${n}`.repeat(40), see: "npm start", walk: [{ did: "opened it", saw: "a list" }] } : {}),
});

describe("prototypes of a big bet", () => {
  test("hold the task from claims until one is picked, and never pass for its own branch", () => {
    const held = task({ id: "1", kind: "feature", title: "prototype 1", priority: 90, prototype: bet() });
    const plain = task({ id: "2" });
    assert.match(claimRefusal(held, "builder", [held, plain]) ?? "", /waits for its prototypes: nobody builds it until the operator has picked/);
    assert.equal(nextClaim([held, plain], "builder")?.id, "2");
    assert.equal(prototypeLabel(held), "prototypes: 0 of 2");
    const picked = { ...held, prototype: bet({ versions: [version(1), version(2)], picked: { n: 2, why: "clear", by: "operator", at: LATER } }) };
    assert.equal(awaitsPrototype(picked), false);
    assert.equal(claimRefusal(picked, "builder", [picked, plain]), null);
    assert.equal(prototypeLabel(plain), null);
    assert.equal(branchFor(picked, "builder", "a6g"), "a6g/b1-prototype-1-built", "a title can't give the task a version's branch");
    assert.equal(branchFor({ ...held, prototype: null }, "builder", "a6g"), "a6g/b1-prototype-1", "and without prototypes the name is as ever");
  });

  test("a pick is written down only from an answer the operator gave once the versions were in", () => {
    const answer = (at: string, by = "operator") => ({ at, by, text: "version 2", kind: "answer" as const });
    const both = bet({ versions: [version(1), { ...version(2), in: LATER }] });
    assert.equal(pickAnswer({ prototype: both, notes: [answer(AT)] }), null, "an answer from before the last came in is about something else");
    assert.equal(pickAnswer({ prototype: both, notes: [answer(LATER, "planner")] }), null);
    assert.equal(pickAnswer({ prototype: both, notes: [answer(LATER)] })?.text, "version 2");
    assert.equal(pickAnswer({ prototype: bet({ versions: [version(1)] }), notes: [answer(LATER)] }), null, "nor before they're all in");
    assert.equal(versionNamed("Version 2: a map"), 2);
    assert.equal(versionNamed("go with 3"), 3);
    assert.equal(versionNamed("version 1, with the header of version 2"), null);
    assert.equal(versionNamed("none of them"), null);
  });

  test("a version's branch doesn't merge, nor one that holds its commits", () => {
    const tasks = [task({ id: "1", prototype: bet({ versions: [version(1), version(2, false)] }) }), task({ id: "2" })];
    assert.match(thrownAway(tasks, "a6g/b1-prototype-2", () => false) ?? "", /is a prototype of task 1, made to be thrown away/);
    assert.match(thrownAway(tasks, "a6g/b1-orders", (ref) => ref === "1".repeat(40)) ?? "", /holds commits of a6g\/b1-prototype-1/);
    assert.equal(
      thrownAway(tasks, "a6g/b1-orders", () => false),
      null
    );
    assert.equal(
      thrownAway([task({ id: "3" })], "a6g/b3-prototype-1", () => true),
      null,
      "a branch that only has such a name merges as ever"
    );
  });

  test("a version's work is known again rebased, cherry-picked or squashed, and other work isn't taken for it", () => {
    const { home } = setup();
    const g = (...args: string[]) => git(home, ...args);
    const shares = (branch: string) => sharesWork(home, branch, "a6g/b9-prototype-1", "a6g/next");
    g("checkout", "-q", "-b", "a6g/b9-prototype-1", "a6g/next");
    const one = commit(home, { "src/map.ts": "export const map = 'throwaway';\n" }, "a map");
    commit(home, { "src/pin.ts": "export const pin = 'throwaway';\n" }, "a pin");
    g("checkout", "-q", "-b", "a6g/b9-on-top");
    commit(home, { "src/more.ts": "export {};\n" }, "the build");
    assert.equal(shares("a6g/b9-on-top"), true);
    g("checkout", "-q", "a6g/next");
    commit(home, { "src/other.ts": "export {};\n" }, "someone else's");
    g("checkout", "-q", "a6g/b9-on-top");
    g("rebase", "-q", "a6g/next");
    assert.equal(shares("a6g/b9-on-top"), true, "rebased");
    g("checkout", "-q", "-b", "a6g/b9-picked", "a6g/next");
    g("cherry-pick", one);
    assert.equal(shares("a6g/b9-picked"), true, "cherry-picked");
    g("checkout", "-q", "-b", "a6g/b9-squashed", "a6g/next");
    g("merge", "-q", "--squash", "a6g/b9-prototype-1");
    g("commit", "-q", "-m", "all of it");
    assert.equal(shares("a6g/b9-squashed"), true, "squashed");
    g("checkout", "-q", "-b", "a6g/b9-own", "a6g/next");
    commit(home, { "src/map.ts": "export const map = 'built properly';\n" }, "a map, built");
    assert.equal(shares("a6g/b9-own"), false, "the same file, written again");
  });

  test("with the tasks unreadable, the merge queue refuses a branch named as a version is, and says why", async () => {
    const { home, run } = setup();
    git(home, "checkout", "-q", "-b", "a6g/b1-prototype-1");
    commit(home, { "src/map.ts": "export const map = 'throwaway';\n" });
    git(home, "checkout", "-q", "a6g/next");
    // A file where the folder of tasks goes.
    write(run, { tasks: "not a folder" });
    const tried = await a6g(["merge", "a6g/b1-prototype-1"], { cwd: home, env: { A6G_HOME_DIR: home, A6G_RUN: run } });
    assert.equal(tried.code, 2, tried.out);
    assert.match(tried.out, /the team's tasks couldn't be read[\s\S]*is named as a prototype is; queue it again/);
  });

  test("from the planner's mark to the operator's pick, and the merge queue's refusals on the way", { timeout: 120_000 }, async () => {
    const { home, run, as, worktree, land, get } = setup();
    await ok(a6g(["task", "add", "Order lunch", "--kind", "feature", "--approved"], as(null)));
    const want = ["task", "prototype", "1", "want", "--versions", "2", "--why", "nobody knows how people will want to order"];
    await refused(a6g(want, as("builder")), /asking for prototypes is the planner's/);
    await refused(a6g(["task", "prototype", "1", "want"], as("planner")), /say why it's worth it/);
    await refused(a6g([...want.slice(0, 4), "--why", "x", "--versions", "9"], as("planner")), /--versions: from 2 to 5/);
    await ok(a6g(want, as("planner")));
    assert.match((await a6g(["task", "list"], as("planner"))).out, /Order lunch ≈ prototypes: 0 of 2/);

    const steps = join(tmp("a6g-steps-"), "steps.txt");
    write(join(steps, ".."), { "steps.txt": "opened it -> today's menu\nchose soup -> it's in the order\nordered -> a time to pick it up\n" });
    const make = async (idea: string, file: string): Promise<string> => {
      const dir = worktree();
      const out = await ok(a6g(["task", "prototype", "1", "start", "--idea", idea], as("builder", dir)));
      const [, n = "", branch = ""] = /version (\d+) of task 1[\s\S]*git branch -m (\S+)/.exec(out) ?? [];
      const done = ["task", "prototype", "1", "done", n, "--see", "npm start", "--walk", steps];
      await refused(a6g(done, as("builder", dir)), /git branch -m a6g\/b1-prototype-/);
      git(dir, "branch", "-m", branch);
      await refused(a6g(done, as("builder", dir)), /has nothing beyond/);
      commit(dir, { [file]: "export const x = 1;\n" });
      await refused(a6g(done.slice(0, -2), as("builder", dir)), /go through it as the person it's for/);
      await ok(a6g(done, as("builder", dir)));
      return dir;
    };
    await refused(a6g(["task", "prototype", "1", "start", "--idea", "x"], as("builder")), /in your own worktree/);
    await refused(a6g(["task", "claim", "1"], as("builder", worktree())), /waits for its prototypes/);
    const first = await make("a list", "src/list.ts");
    await refused(a6g(["task", "prototype", "1", "pick", "1", "--why", "x"], as("planner")), /once they're in \(1 of 2\)/);
    await make("a map", "src/map.ts");
    await refused(a6g(["task", "prototype", "1", "start", "--idea", "a chat"], as("builder", worktree())), /has the 2 versions it asked for/);

    // In, they're the operator's: the planner neither picks nor calls them off, until there's an answer to write down.
    await refused(a6g(["task", "prototype", "1", "pick", "1", "--why", "x"], as("planner")), /they haven't answered since the versions came in/);
    await refused(a6g(["task", "prototype", "1", "off", "--reason", "x"], as("planner")), /what's built is the operator's to say now/);
    await ok(
      a6g(
        [
          "task",
          "status",
          "1",
          "question",
          "--headline",
          "Which way of ordering?",
          "--options",
          "Version 1: a list | Version 2: a map | None of them",
        ].concat([
          "--topic",
          "design",
          "--stakes",
          "low",
          "--confidence",
          "high",
          "--builds",
          "none",
          "--recommend",
          "(a), it's the quickest to use",
          "--reason",
          "They were each tried as a customer would.",
        ]),
        as("planner")
      )
    );
    await ok(a6g(["task", "answer", "1", "b"], as(null)));
    await refused(a6g(["task", "prototype", "1", "pick", "1"], as("planner")), /the operator's answer names version 2/);
    await refused(a6g(["task", "prototype", "1", "pick", "2"], as("builder")), /recording the operator's pick is the planner's/);
    await ok(a6g(["task", "prototype", "1", "pick", "2"], as("planner")));
    const picked = await get("1");
    assert.equal(picked.prototype?.picked?.n, 2);
    assert.match(picked.prototype?.picked?.why ?? "", /^the operator answered: Version 2: a map$/);
    assert.equal(picked.prototype?.versions[1]?.walk?.length, 3);
    await ok(a6g(["task", "status", "1", "approved"], as("planner")));

    // Neither a version nor a branch with its commits is submitted or merges, whoever approved it.
    const queue = (branch: string) => a6g(["merge", branch], { cwd: home, env: { A6G_HOME_DIR: home, A6G_RUN: run } });
    await refused(queue("a6g/b1-prototype-1"), /is a prototype of task 1, made to be thrown away/);
    const sha = git(home, "rev-parse", "a6g/b1-prototype-1");
    await refused(
      a6g(["verdict", "review", "a6g/b1-prototype-1", "approve", "--sha", sha, "--risk", "low", "--note", "ok"], as("reviewer")),
      /There's nothing to review on it/
    );
    assert.equal((await get("1")).sha, null, "no version's commit passes for the task's round");
    const dir = worktree();
    assert.match(await ok(a6g(["task", "claim", "1"], as("builder", dir))), /version 2 was picked[\s\S]*Build it properly on the task's own branch/);
    git(dir, "branch", "-m", "a6g/b1-order-lunch");
    git(dir, "merge", "-q", "--ff-only", "a6g/b1-prototype-2");
    commit(dir, { "src/more.ts": "export const y = 1;\n" });
    await refused(a6g(["task", "submit", "1"], as("builder", dir)), /holds commits of a6g\/b1-prototype-2/);
    const built = await land("a6g/b1-order-lunch");
    assert.equal(built.code, 2, built.out);
    assert.match(built.out, /holds commits of a6g\/b1-prototype-2/);

    // Built afresh, it merges and closes the task.
    git(dir, "reset", "-q", "--hard", "a6g/next");
    commit(dir, { "src/order.ts": "export const order = 1;\n" });
    await ok(a6g(["task", "submit", "1"], as("builder", dir)));
    const merged = await land("a6g/b1-order-lunch");
    assert.equal(merged.code, 0, merged.out);
    assert.equal((await get("1")).status, "done");
    assert.equal(git(home, "ls-tree", "--name-only", "a6g/next", "src/list.ts", "src/map.ts"), "");
    assert.ok(first);
  });

  test("the operator picks for themselves, or none; the planner calls off only its own, before they're in", async () => {
    const { as, get, run } = setup();
    for (const title of ["One", "Two", "Three"]) await ok(a6g(["task", "add", title, "--kind", "feature", "--approved"], as(null)));
    const store = fileStore(run, "fixture");
    const one = await get("1");
    await store.tasks.replace({ ...one, prototype: bet({ versions: [version(1), version(2)] }) });
    await refused(a6g(["task", "prototype", "1", "pick", "7", "--why", "x"], as(null)), /pick a version that's in \(1, 2\), or none/);
    await refused(a6g(["task", "prototype", "1", "pick", "none"], as(null)), /say what decided it/);
    await ok(a6g(["task", "prototype", "1", "pick", "none", "--why", "neither is quicker than today"], as(null)));
    assert.match((await a6g(["task", "show", "1"], as("builder"))).out, /none was picked \(neither is quicker than today\); it's built as it's written/);
    await refused(a6g(["task", "prototype", "1", "pick", "1", "--why", "x"], as(null)), /settled already/);

    await ok(a6g(["task", "prototype", "2", "want", "--why", "a guess"], as("planner")));
    await ok(a6g(["task", "prototype", "2", "off", "--reason", "it shrank"], as("planner")));
    assert.equal(prototypeLabel(await get("2")), "prototypes: called off");
    await ok(a6g(["task", "prototype", "3", "want", "--why", "I want to see it"], as(null)));
    await refused(a6g(["task", "prototype", "3", "off", "--reason", "no budget"], as("planner")), /the operator asked for them/);
  });

  test("the pick is put to the operator at every level of the agreement, and past a council", async () => {
    const { as, get, run } = setup({ roles: { ...ROLES, councillor: { limit: 3 } } });
    await ok(a6g(["task", "add", "One", "--kind", "feature", "--approved"], as(null)));
    const ask = ["task", "status", "1", "question", "--topic", "design", "--stakes", "low", "--confidence", "high", "--headline", "Which version?"].concat(
      ["--options", "Version 1 | Version 2 | None of them", "--builds", "none", "--recommend", "(a), it is quicker", "--reason", "Both were tried."]
    );
    await refused(a6g(ask, as("planner")), /a question goes to the council first/);
    await fileStore(run, "fixture").tasks.replace({ ...(await get("1")), prototype: bet({ versions: [version(1), version(2)] }) });
    await ok(a6g(ask, as("planner")));
    assert.equal((await get("1")).status, "question");
  });

  test("the operator's pause and an unapproved task stop a version as they stop a claim", async () => {
    const { as, worktree } = setup();
    await ok(a6g(["task", "add", "One", "--kind", "feature"], as("planner")));
    await ok(a6g(["task", "prototype", "1", "want", "--why", "a guess"], as("planner")));
    await refused(a6g(["task", "prototype", "1", "start", "--idea", "a list"], as("builder", worktree())), /task 1 is (triage|proposed), not approved/);
  });

  test("the planner reads where each stands", () => {
    const said = (t: Partial<Task>): string => summary([task({ id: "1", kind: "feature", ...t })], { approval: "operator" });
    const both = bet({ versions: [version(1), version(2)] });
    assert.match(
      said({ prototype: bet({ versions: [version(1), version(2, false)] }) }),
      /Prototypes \(held from claims[^:]*\): #1 task 1: 1 of 2 in, 1 being made/
    );
    assert.match(said({ prototype: both }), /all in: raise it with the versions as its options/);
    assert.match(said({ prototype: both, status: "question" }), /all in, with the operator/);
    assert.match(
      said({ prototype: both, status: "question", notes: [{ at: LATER, by: "operator", text: "version 1", kind: "answer" }] }),
      /write down their pick/
    );
    assert.doesNotMatch(said({}), /Prototypes/);
  });
});

const small = (fields: Partial<Task> & { id: string }): Task =>
  task({ area: "orders", score: { size: "S" } as Task["score"], severity: "minor", ...fields } as Partial<Task> & { id: string });

describe("small findings built together", () => {
  test("only small, related, unbegun findings with nothing to do with security", () => {
    const rules = { roles: ["builder", "tester"], security: (paths: string[]) => paths.filter((path) => path.startsWith("src/auth/")) };
    const why = (fields: Partial<Task>, lead: Partial<Task> = {}): string => {
      const [a, b] = [small({ id: "1", ...lead }), small({ id: "2", ...fields })];
      return groupRefusal(a, [b], [a, b], rules) ?? "fine";
    };
    assert.equal(why({}), "fine");
    assert.equal(why({ kind: "ux", area: null, files: ["src/orders/list.ts"] }, { files: ["src/orders/"] }), "fine", "the same files will do");
    assert.match(why({ area: "menus" }), /#2 shares no area or files with #1/);
    assert.match(why({ kind: "feature" }), /is feature work: a group is of findings/);
    assert.match(why({ kind: "test" }), /no one role on this team builds them all \(bug, test\)/);
    assert.match(why({ score: { size: "M" } as Task["score"] }), /is size M: only size S/);
    assert.match(why({ score: null }), /has no size yet/);
    assert.match(why({ files: ["src/auth/session.ts"] }), /touches security/);
    assert.match(why({ area: "auth" }, { area: "auth" }), /#1 touches security/);
    assert.match(why({ security: { files: [], seen: true } }), /touches security/);
    assert.match(why({ critical: ["src/pay.ts"] }), /critical paths/);
    assert.match(why({ severity: "blocker" }), /is a blocker/);
    assert.match(why({ status: "building" }), /is building/);
    assert.match(why({ branch: "a6g/b2-x" }), /begun already/);
    assert.match(why({ after: ["9"] }), /waits for other work/);
    assert.match(groupRefusal(small({ id: "1" }), [], [], rules) ?? "", /name the others too/);
    const many = ["2", "3", "4", "5", "6"].map((id) => small({ id }));
    assert.match(groupRefusal(small({ id: "1" }), many, many, rules) ?? "", /at most 5/);
  });

  test("the others are held while the lead is to come, and free once it's turned down", () => {
    const lead = small({ id: "1", group: { lead: "1", with: ["2"], files: [], by: "planner", at: AT } });
    const other = small({ id: "2", priority: 99, group: { lead: "1", by: "planner", at: AT } });
    assert.match(claimRefusal(other, "builder", [lead, other]) ?? "", /is built with #1, on its branch: claim that one/);
    assert.equal(nextClaim([lead, other], "builder")?.id, "1");
    assert.deepEqual(builtWith("1", [lead, other]), ["2"]);
    assert.equal(groupLabel(lead), "built with #2");
    assert.equal(groupLabel(other), "built on #1's branch");
    const turned = { ...lead, status: "rejected" as const };
    assert.equal(leadOf(other, new Map([[turned.id, turned]])), null);
    assert.equal(claimRefusal(other, "builder", [turned, other]), null);
  });

  test("one branch, one review, and the merge closes each with its own history", { timeout: 120_000 }, async () => {
    const { as, worktree, land, get, run } = setup();
    const store = fileStore(run, "fixture");
    for (const [title, file] of [
      ["Total is off by a cent", "src/total.ts"],
      ["Total has no label", "src/label.ts"],
      ["Total wraps on a phone", "src/wrap.ts"],
      ["Total flickers", "src/flicker.ts"],
    ] as const)
      await ok(a6g(["task", "add", title, "--kind", "bug", "--sev", "minor", "--area", "orders", "--files", file, "--approved"], as(null)));
    await refused(a6g(["task", "group", "1", "2"], as("planner")), /has no size yet/);
    for (const id of ["1", "2", "3", "4"]) await store.tasks.replace({ ...(await get(id)), score: { size: "S" } as Task["score"] });
    await refused(a6g(["task", "group", "1", "2"], as("builder")), /grouping work is the planner's/);
    await refused(a6g(["task", "group", "1", "9"], as("planner")), /no task 9/);
    await ok(a6g(["task", "group", "1", "2,3", "4"], as("planner")));
    assert.deepEqual((await get("1")).files, ["src/total.ts", "src/label.ts", "src/wrap.ts", "src/flicker.ts"], "claimed, it holds everyone's files");
    await refused(a6g(["task", "group", "2", "3"], as("planner")), /is in a group already/);
    await ok(a6g(["task", "group", "4", "off"], as("planner")));
    assert.deepEqual((await get("1")).files, ["src/total.ts", "src/label.ts", "src/wrap.ts"]);
    assert.equal((await get("4")).group, null);

    const dir = worktree();
    await refused(a6g(["task", "claim", "2"], as("builder", dir)), /is built with #1, on its branch/);
    assert.match(await ok(a6g(["task", "claim", "1"], as("builder", dir))), /built with #2, #3, on one branch with one review: read each/);
    await refused(a6g(["task", "group", "1", "off"], as("planner")), /is begun, with the others' work on its branch/);
    git(dir, "branch", "-m", "a6g/b1-total");
    commit(dir, { "src/total.ts": "export const total = 1;\n" }, "#1: the total adds up");
    await refused(a6g(["task", "submit", "1"], as("builder", dir)), /#2 and #3 are built on this branch too, and no commit names them/);
    commit(dir, { "src/label.ts": "export const label = 1;\n" }, "#2: a label");
    await refused(a6g(["task", "submit", "1"], as("builder", dir)), /#3 is built on this branch too, and no commit names it/);
    commit(dir, { "src/wrap.ts": "export const wrap = 1;\n" }, "#3: it wraps");
    await ok(a6g(["task", "submit", "1"], as("builder", dir)));
    const merged = await land("a6g/b1-total");
    assert.equal(merged.code, 0, merged.out);
    assert.match(merged.out, /Closed: 1 2 3\./);
    for (const id of ["1", "2", "3"]) {
      const t = await get(id);
      assert.equal(t.status, "done");
      assert.equal(t.branch, "a6g/b1-total");
      assert.ok(
        t.history.some((e) => /merged a6g\/b1-total at/.test(e.what)),
        `#${id} has the merge in its own history`
      );
    }
    assert.equal((await get("4")).status, "approved", "the one that left isn't closed with them");
  });

  test("the merge closes with the lead only those a commit names, that nobody is asking something about, once the lead closed", async () => {
    const grouped = async (lead: Partial<Task>, other: Partial<Task> = {}) => {
      const store = fileStore(tmp("a6g-run-"), "fixture");
      const add = async (id: string, fields: Partial<Task>): Promise<void> => {
        const { id: _id, version: _version, ...rest } = small({ id, ...fields });
        await store.tasks.create(rest);
      };
      await add("1", {
        status: "review",
        branch: "a6g/b1-lead",
        sha: "aaa1",
        group: { lead: "1", with: ["2", "3"], files: [], by: "planner", at: AT },
        ...lead,
      });
      await add("2", { group: { lead: "1", by: "planner", at: AT }, ...other });
      await add("3", { group: { lead: "1", by: "planner", at: AT } });
      return store;
    };
    const merge = async (store: Awaited<ReturnType<typeof grouped>>, words: string, over: { branch?: string; tip?: string } = {}) => {
      const names = (id: string): boolean => namesTask(words, id);
      const result = await closeMerged(store, ["1"], { branch: "a6g/b1-lead", sha: "m1", tip: "aaa1", names, ...over });
      return { ...result, now: (await store.tasks.all()).map((t) => t.status) };
    };
    const partly = await merge(await grouped({}), "#1: a\n#3: c, not #21");
    assert.deepEqual(
      [partly.closed, partly.now],
      [
        ["1", "3"],
        ["done", "approved", "done"],
      ]
    );
    assert.match(partly.skipped.join(), /#2 was grouped with #1, and no commit of a6g\/b1-lead names it/);
    const asked = await merge(await grouped({}, { status: "question" }), "#2 #3");
    assert.deepEqual(asked.now, ["done", "question", "done"]);
    assert.match(asked.skipped.join(), /#2 was built with #1, and stays question/);
    // The lead not closed: nothing of its group is.
    for (const [lead, over] of [
      [{}, { tip: "bbb2" }],
      [{ status: "building" }, {}],
      [{}, { branch: "a6g/b9-other" }],
    ] as [Partial<Task>, { branch?: string; tip?: string }][]) {
      const { now } = await merge(await grouped(lead), "#1 #2 #3", over);
      assert.deepEqual(now.slice(1), ["approved", "approved"], JSON.stringify([lead, over]));
    }
    // Cut off among its writes: the lead is the last, so the merge still finds it open, and the rest is closed with it then.
    const store = await grouped({});
    let writes = 0;
    const cut = {
      ...store,
      tasks: { ...store.tasks, replace: (t: Task) => (++writes > 1 ? Promise.reject(new Error("killed")) : store.tasks.replace(t)) },
    };
    await assert.rejects(merge(cut, "#1 #2 #3"), /killed/);
    assert.deepEqual(
      (await store.tasks.all()).map((t) => t.status),
      ["review", "done", "approved"]
    );
    assert.deepEqual((await merge(store, "#1 #2 #3")).now, ["done", "done", "done"]);
  });
});

test("the guard keeps both to their roles", async () => {
  const { home } = setup();
  await holds([
    bash(home, "planner", "a6g task group 1 2 3", "allow"),
    bash(home, "builder", "a6g task group 1 2 3", "refuse"),
    bash(home, "reviewer", "a6g task group 1 off", "refuse"),
    bash(home, "planner", 'a6g task prototype 1 want --why "x"', "allow"),
    bash(home, "builder", 'a6g task prototype 1 want --why "x"', "refuse"),
    bash(home, "builder", 'a6g task prototype 1 start --idea "x"', "allow"),
    bash(home, "reviewer", 'a6g task prototype 1 start --idea "x"', "refuse"),
    bash(home, "builder", "a6g task prototype 1 pick 2", "refuse"),
    bash(home, "builder", "a6g task prototype '#1' pick 2", "refuse"),
    bash(home, "tester", 'a6g task prototype 1 off --reason "x"', "refuse"),
  ]);
});
