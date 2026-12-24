// A role, a check and a schedule a team adds for itself, with no change to the factory: what each base may do, and that
// the claims, the guard, the merge queue's rules and the map all hold them to it.
import { a6g, baseTeam, commit, git, guard, makeRepo, ROOT } from "./helpers.ts";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { reviewRequired } from "../lib/branches.ts";
import { agentOf, loadTeam, normalize, type RawTeam, roleForBranch } from "../lib/config.ts";
import { codeActs, loadHandoffs } from "../lib/handoffs.ts";
import { compile } from "../lib/prompts.ts";
import { fileStore } from "../lib/tasks/files.ts";
import { branchFor, claimRefusal, moveRefusal, newTask, type Task, ticketOf } from "../lib/tasks/model.ts";
import { validator } from "./jsonschema.ts";

const roles: RawTeam["roles"] = {
  planner: {},
  builder: { limit: 1 },
  reviewer: {},
  "docs-writer": { base: "writes", summary: "keeps the guides true", write: ["^docs/"], limit: 1 },
  privacy: { base: "judges" },
  scout: { base: "reads", model: "sonnet" },
};
const files = {
  ".a6g/roles/docs-writer.md": "Keep docs/ true to the app.\n",
  ".a6g/roles/privacy.md": "Say what personal data a change touches.\n",
  ".a6g/roles/scout.md": "Look for packages that are out of date.\n",
  ".a6g/handoffs.json": {
    checks: { privacy: { title: "Privacy", before: "merging", when: { area: ["accounts"] }, do: ["start privacy"] } },
    schedules: { packages: { title: "Look at packages", every: "week", do: ["start scout"], by: "code" } },
  },
};
const team = baseTeam({ board: "tasks", tasks: { store: "files" }, roles });
const problemsOf = (given: Record<string, unknown>): string => normalize({ ...team, roles: { ...roles, ...given } } as never, "/x").problems.join("; ");

describe("a role of the team's own", () => {
  const home = makeRepo(team, files);
  const loaded = loadTeam(home);

  test("is held to its base", () => {
    assert.deepEqual(loaded.problems, []);
    const { "docs-writer": writer, privacy, scout } = loaded.roles;
    assert.equal(writer?.worktree, true);
    assert.equal(writer?.branch, "^a6g/x-docs-writer-\\d+-");
    assert.equal(privacy?.readOnly, true);
    assert.deepEqual(scout?.write, []);
    assert.deepEqual([agentOf("privacy", privacy), agentOf("reviewer", loaded.roles["reviewer"])], ["a6g:own-judges", "a6g:reviewer"]);
    for (const base of ["reads", "judges", "writes"]) assert.ok(existsSync(join(ROOT, "plugin", "agents", `own-${base}.md`)));
  });

  test("is refused when it asks for more, or isn't written", () => {
    const refused: [Record<string, unknown>, RegExp][] = [
      [{ gardener: {} }, /gardener: no such role .*"base": "reads", "judges", "writes"/],
      [{ gardener: { base: "merges" } }, /gardener\.base: "reads", "judges", "writes"/],
      [{ gardener: { base: "writes" } }, /gardener\.write: say what it may change/],
      [{ gardener: { base: "reads", write: ["*"] } }, /gardener\.write: a role that reads changes nothing/],
      [{ gardener: { base: "judges", readOnly: false } }, /gardener\.readOnly/],
      [{ dispatcher: { base: "reads" } }, /dispatcher: the factory uses that name/],
      [{ "own-reads": { base: "reads" } }, /the factory uses that name/],
      [{ "wave-2": { base: "reads" } }, /wave-2: a name in lower case/],
      [{ builder: { base: "writes" } }, /builder\.base: the builder is the factory's own role/],
    ];
    for (const [given, problem] of refused) assert.match(problemsOf(given), problem, JSON.stringify(given));
    assert.throws(() => loadTeam(makeRepo(team)), /roles\.scout: write what it does in \.a6g\/roles\/scout\.md/);
  });

  test("passes the schema as it passes the loader", () => {
    const takes = validator(JSON.parse(readFileSync(join(ROOT, "schema", "team.schema.json"), "utf8")));
    assert.deepEqual(takes(team), []);
    for (const wrong of [{ gardener: {} }, { gardener: { base: "writes" } }, { gardener: { base: "reads", branch: "^x" } }])
      assert.notDeepEqual(takes({ ...team, roles: { ...roles, ...wrong } }), [], JSON.stringify(wrong));
  });

  test("works by the operator's words, and the planner knows it", () => {
    const own = compile(loaded, "scout");
    assert.match(own, /## What you do\n\nYou are the team's \*\*scout\*\*[\s\S]*Look for packages that are out of date/);
    assert.doesNotMatch(own, /operator's notes for the scout/);
    assert.match(compile(loaded, "privacy"), /a6g verdict check <check> <branch>/);
    assert.match(compile(loaded, "docs-writer"), /a6g task claim/);
    const planner = compile(loaded, "planner");
    assert.match(planner, /\| docs-writer \| .*keeps the guides true \|/);
    assert.match(
      planner,
      /## What code does here[\s\S]*\*\*Privacy\*\* \(`privacy`\): before a branch merges, only for the area accounts[\s\S]*Look at packages/
    );
    assert.equal(codeActs(loadHandoffs(home, loaded)), true);
  });

  test("the guard lets each do its base's work and nothing more", () => {
    const as = (role: string, base: string) => ({
      env: { A6G_TEAM: "fixture", A6G_ROLE: role, A6G_BASE: base, A6G_HOME_DIR: home, A6G_RUN: join(home, ".a6g/run") },
    });
    const says = (role: string, base: string, tool: string, input: Record<string, unknown>): string =>
      guard(home, `a6g:own-${base}`, tool, input, as(role, base) as never).outcome;
    const bash = (command: string) => ({ command });
    assert.equal(says("docs-writer", "writes", "Bash", bash("a6g task claim")), "allow");
    assert.equal(says("scout", "reads", "Bash", bash("a6g task claim")), "refuse");
    assert.equal(says("privacy", "judges", "Bash", bash("a6g verdict review a6g/b1-x approve")), "refuse");
    assert.equal(says("privacy", "judges", "Bash", bash("a6g merge a6g/b1-x --queue")), "refuse");
    assert.equal(says("scout", "reads", "Write", { file_path: join(home, "src/app.ts") }), "refuse");
    assert.equal(says("docs-writer", "writes", "Write", { file_path: join(home, "docs/guide.md") }), "allow");
    assert.equal(says("docs-writer", "writes", "Write", { file_path: join(home, "src/app.ts") }), "refuse");
    // Another agent type in its session isn't the role.
    assert.equal(guard(home, "a6g:builder", "Write", { file_path: join(home, "docs/guide.md") }, as("docs-writer", "writes") as never).outcome, "refuse");
  });
});

describe("work meant for a role of the team's own", () => {
  const task = (fields: Partial<Task> = {}): Task =>
    ({ ...newTask({ team: "t", title: "Fix the guide", kind: "chore", status: "approved", by: "planner" }), id: "12", version: 1, ...fields }) as Task;

  test("is that role's alone, and what's meant for nobody isn't its", () => {
    const meant = task({ role: "docs-writer" });
    assert.equal(claimRefusal(meant, "docs-writer", [meant]), null);
    assert.match(claimRefusal(meant, "builder", [meant]) ?? "", /meant for the docs-writer/);
    assert.match(claimRefusal(task(), "docs-writer", [task()]) ?? "", /doesn't claim tasks that aren't meant for it/);
    assert.equal(moveRefusal(meant, "building", "claim", "docs-writer", { all: [meant] }), null);
    assert.match(moveRefusal(task(), "building", "claim", "scout", { all: [task()] }) ?? "", /doesn't claim tasks/);
  });

  test("has a branch of its own, in its lane, and is always reviewed", () => {
    const branch = branchFor(task(), "docs-writer", "a6g");
    assert.equal(branch, "a6g/x-docs-writer-12-fix-the-guide");
    assert.equal(ticketOf(branch, "a6g"), "12");
    assert.deepEqual(
      ["a6g/b12-x", "a6g/t-12-x", "a6g/s12-x/v2"].map((name) => ticketOf(name, "a6g")),
      ["12", "12", "12"]
    );
    const { team: given } = normalize(team as never, "/x");
    assert.equal(roleForBranch(given, branch), "docs-writer");
    const review = { required: ["builder"], removedPattern: null };
    assert.equal(reviewRequired(review, { role: "docs-writer", touchesHarness: false, diff: () => "" }), true);
    assert.equal(reviewRequired(review, { role: "tester", touchesHarness: false, diff: () => "" }), false);
  });

  test("one that judges fetches the branch it judges, wherever it was built", async () => {
    const spread = loadTeam(makeRepo({ ...team, tasks: { store: "mongo", lead: "studio" }, push: { remote: "origin" } }, files));
    assert.match(compile(spread, "privacy"), /`a6g task fetch <id>`/);
    assert.doesNotMatch(compile(spread, "scout"), /`a6g task fetch <id>`/);
    assert.doesNotMatch(compile(loadTeam(makeRepo(team, files)), "privacy"), /`a6g task fetch <id>`/);
    const home = makeRepo(team, files);
    const run = join(home, ".a6g/run");
    const { tasks } = fileStore(run, "fixture");
    const made = await tasks.create(newTask({ team: "fixture", title: "Names", kind: "bug", status: "approved", by: "planner" }));
    await tasks.replace({ ...made, status: "review", branch: "a6g/b1-names", sha: "a".repeat(40) });
    const fetches = (role: string) =>
      a6g(["task", "fetch", "1"], { cwd: home, env: { A6G_NO_DISPATCH: "1", A6G_TEAM: "fixture", A6G_ROLE: role, A6G_HOME_DIR: home, A6G_RUN: run } });
    const own = await fetches("privacy");
    assert.equal(own.code, 0, own.out);
    assert.match((await fetches("scout")).out, /whoever judges a task's branch fetch it/);
  });

  test("goes from the planner's edit to its branch in review, by the commands", async () => {
    const home = makeRepo(team, { ...files, "docs/guide.md": "old\n" });
    const run = join(home, ".a6g/run");
    const mine = { cwd: home, env: { ...process.env, A6G_RUN: run } };
    const env = (role: string) => ({ ...process.env, A6G_NO_DISPATCH: "1", A6G_TEAM: "fixture", A6G_ROLE: role, A6G_HOME_DIR: home, A6G_RUN: run });
    assert.equal((await a6g(["task", "add", "Fix the guide", "--kind", "chore", "--files", "docs/", "--approved"], mine)).code, 0);
    assert.match((await a6g(["task", "edit", "1", "--role", "scout"], mine)).out, /--role: docs-writer/);
    const edited = await a6g(["task", "edit", "1", "--role", "docs-writer"], mine);
    assert.equal(edited.code, 0, edited.out);
    const tree = `${home}-tree`;
    git(home, "worktree", "add", "-q", "-b", "scratch", tree, "a6g/next");
    assert.notEqual((await a6g(["task", "claim"], { cwd: tree, env: env("builder") })).code, 0, "a builder has nothing to claim");
    const claimed = await a6g(["task", "claim"], { cwd: tree, env: env("docs-writer") });
    assert.equal(claimed.code, 0, claimed.out);
    assert.match(claimed.out, /a6g\/x-docs-writer-1-fix-the-guide/);
    git(tree, "branch", "-m", "a6g/x-docs-writer-1-fix-the-guide");
    commit(tree, { "docs/guide.md": "new\n" });
    const submitted = await a6g(["task", "submit", "1"], { cwd: tree, env: env("docs-writer") });
    assert.equal(submitted.code, 0, submitted.out);
  });
});
