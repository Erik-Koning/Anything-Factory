import { baseTeam, makeRepo, write } from "./helpers.ts";
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  FACTORY_PATH,
  factoryPath,
  factoryWrite,
  instanceId,
  laneAllows,
  loadTeam,
  normalize,
  ROLES,
  roleForBranch,
  roleForInstance,
  roleOfAgent,
  TeamError,
  type RawTeam,
} from "../lib/config.ts";
import { inShort } from "../lib/util.ts";

const norm = (raw: RawTeam | Record<string, unknown>) => normalize({ name: "fixture", branch: "a6g/next", ...raw } as RawTeam, "");

describe("config", () => {
  test("defaults", () => {
    const { team, problems } = norm({});
    assert.deepEqual(problems, []);
    assert.deepEqual(Object.keys(team.roles), ["planner", "builder", "reviewer"]);
    assert.equal(team.roles.builder?.limit, ROLES["builder"]?.limit);
    assert.deepEqual(team.roles.builder?.write, ["*"]);
    assert.equal(team.roles.builder?.branch, "^a6g/b\\d+-");
    assert.equal(team.roles.reviewer?.readOnly, true);
    assert.deepEqual(team.protectedBranches, ["main", "master", "production", "prod"]);
    assert.equal(team.board.type, "tasks");
    assert.equal(team.push, null);
    assert.equal(team.isolation, "strict");
    assert.equal(team.watchdog.tickEveryMin, 10);
    assert.equal(team.gate.quick, null);
  });

  test("branch patterns follow branchPrefix, and a given branch wins", () => {
    const { team } = norm({ branchPrefix: "loop", roles: { planner: {}, builder: {}, tester: { write: ["^e2e/"] }, reviewer: { branch: "^nope/" } } });
    assert.equal(team.roles.builder?.branch, "^loop/b\\d+-");
    assert.equal(team.roles.tester?.branch, "^loop/t-");
    assert.equal(team.roles.reviewer?.branch, undefined, "only builders and testers have branches");
    const custom = norm({ roles: { planner: {}, builder: { branch: "^concept/b\\d+-" } } }).team;
    assert.equal(custom.roles.builder?.branch, "^concept/b\\d+-");
  });

  test("durations, push and board", () => {
    const { team } = norm({
      push: { every: "6h" },
      board: { github: { label: "loop" } },
      watchdog: { tickEvery: "5m", stuckAfter: "45m", pruneAfter: "2h", doneTickEvery: "1d" },
      gate: { full: "make check" },
    });
    assert.deepEqual(team.push, { remote: "origin", branch: "a6g/next", everyMin: 360, pullRequest: null });
    assert.deepEqual(team.board, { type: "github", label: "loop" });
    assert.deepEqual(team.watchdog, { tickEveryMin: 5, stuckAfterMin: 45, pruneAfterMin: 120, doneTickEveryMin: 1440 });
    assert.equal(team.gate.quick, "make check", "quick falls back to full");
    assert.equal(norm({ finish: "a6g pages done" }).team.progress, "a6g pages status");
  });

  test("problems", () => {
    const problems = (raw: Record<string, unknown>) => normalize(raw as RawTeam, "").problems.join("\n");
    assert.match(problems({ name: "Bad Name", branch: "x" }), /name:/);
    assert.match(problems({ name: "ok" }), /branch:/);
    assert.match(problems({ name: "ok", branch: "x", owner: "not-an-email" }), /owner:/);
    assert.match(problems({ name: "ok", branch: "x", roles: { planner: {}, wizard: {} } }), /roles\.wizard: no such role/);
    assert.match(problems({ name: "ok", branch: "x", roles: { builder: {} } }), /every team has a planner/);
    assert.match(problems({ name: "ok", branch: "x", roles: { planner: {}, builder: { write: ["("] } } }), /roles\.builder\.write\[0\]/);
    assert.match(problems({ name: "ok", branch: "x", roles: { planner: {}, builder: { limit: 1.5 } } }), /roles\.builder\.limit/);
    assert.match(problems({ name: "ok", branch: "x", roles: { planner: {}, tester: {} } }), /roles\.tester\.write/);
    assert.match(problems({ name: "ok", branch: "x", policies: { deploy: "maybe" } }), /policies\.deploy/);
    assert.match(problems({ name: "ok", branch: "x", policies: { teleport: "allow" } }), /policies\.teleport: no such policy/);
    assert.match(problems({ name: "ok", branch: "x", never: [{ rule: "x" }] }), /never\[0\]\.reason/);
    assert.match(problems({ name: "ok", branch: "x", isolation: "loose" }), /isolation/);
    assert.match(normalize({ name: "ok", branch: "x", flavour: 1 } as RawTeam, "").warnings.join("\n"), /unknown key "flavour"/);
    assert.match(problems({ name: "ok", branch: "x", roles: { planner: {}, innovator: { minQueue: -1 } } }), /roles\.innovator\.minQueue/);
    const queue = normalize({ name: "ok", branch: "x", roles: { planner: {}, builder: { minQueue: 3 }, innovator: { minQueue: 0 } } } as RawTeam, "");
    assert.match(queue.warnings.join("\n"), /roles\.builder\.minQueue: only the innovator's keeps ideas queued \(ignored\)/);
    assert.equal(queue.team.roles["innovator"]?.minQueue, 0);
    assert.equal(queue.team.roles["builder"]?.minQueue, undefined);
  });

  test("the operator approving every proposal leaves no approver to start; with thresholds it stays", () => {
    const roles = { planner: {}, builder: {}, approver: {} };
    const operator = norm({ roles, approval: { mode: "operator" } });
    assert.deepEqual(Object.keys(operator.team.roles), ["planner", "builder"]);
    assert.match(operator.warnings.join("\n"), /roles\.approver: approval\.mode "operator" leaves the approver nothing to decide/);
    assert.ok(norm({ roles, approval: { mode: "thresholds" } }).team.roles["approver"]);
  });

  test("older [rule, reason] and [title, command] arrays are accepted", () => {
    const { team, problems } = norm({
      never: [["\\bx\\b", "no x"]],
      commandOwners: [["\\by\\b", ["planner"], "only the planner"]],
      context: [["Board", "ls"]],
    });
    assert.deepEqual(problems, []);
    assert.deepEqual(team.never, [{ rule: "\\bx\\b", reason: "no x" }]);
    assert.deepEqual(team.commandOwners, [{ rule: "\\by\\b", roles: ["planner"], reason: "only the planner" }]);
    assert.deepEqual(team.context, [{ title: "Board", command: "ls" }]);
  });

  test("lanes, branches, instances and agent names", () => {
    const { team } = norm(baseTeam());
    assert.ok(laneAllows(team, "builder", "src/app.ts"));
    assert.ok(!laneAllows(team, "builder", "e2e/a.spec.ts"), "deny wins");
    assert.ok(laneAllows(team, "tester", "e2e/a.spec.ts"));
    assert.ok(!laneAllows(team, "tester", "src/app.ts"));
    assert.ok(!laneAllows(team, "reviewer", "README.md"));
    assert.ok(!laneAllows(team, "Explore", "README.md"), "a role the team doesn't have writes nothing");
    assert.ok(laneAllows(team, "planner", ".a6g/lessons.md"));
    assert.ok(laneAllows(team, "planner", ".a6g/decisions.md"));
    assert.ok(!laneAllows(team, "planner", ".a6g/direction.md"), "the direction is the operator's");
    assert.equal(roleForBranch(team, "a6g/b12-thing"), "builder");
    assert.equal(roleForBranch(team, "a6g/t-specs"), "tester");
    assert.equal(roleForBranch(team, "feature/x"), null);
    assert.equal(instanceId(team, "builder"), "a6g-fixture-builder");
    assert.equal(roleForInstance(team, "a6g-fixture-builder"), "builder");
    assert.equal(roleForInstance(team, "claudeBuilder"), null);
    assert.equal(roleForInstance(norm({ ...baseTeam(), legacyInstances: { claudeBuilder: "builder" } }).team, "claudeBuilder"), "builder");
    assert.equal(roleOfAgent("a6g:ux-specialist"), "ux-specialist");
    assert.equal(roleOfAgent("Explore"), "Explore");
    assert.equal(roleOfAgent(undefined), "");
  });

  test("a scaffolder works on its own branch with a builder's lane plus the harness manifest, and is reviewed", () => {
    const { team, problems } = norm({ ...baseTeam(), roles: { planner: {}, builder: {}, reviewer: {}, scaffolder: {} } });
    assert.deepEqual(problems, []);
    assert.equal(team.roles.scaffolder?.branch, "^a6g/s\\d+-");
    assert.equal(team.roles.scaffolder?.worktree, true);
    assert.equal(roleForBranch(team, "a6g/s12-playwright"), "scaffolder");
    assert.equal(roleForBranch(team, "a6g/b12-playwright"), "builder");
    assert.ok(laneAllows(team, "scaffolder", "playwright.config.ts"));
    assert.ok(!factoryWrite(team, "scaffolder", ".a6g/harness.json"), "the manifest is in its lane");
    assert.ok(factoryWrite(team, "scaffolder", ".a6g/team.json"), "the rules are not");
    assert.ok(factoryWrite(team, "scaffolder", ".a6g/adapters/gate.sh"), "nor the gate");
    assert.ok(factoryWrite(team, "builder", ".a6g/harness.json"), "only the scaffolder writes the manifest");
    assert.deepEqual(team.review.required, ["builder", "scaffolder"]);
    assert.ok(team.review.removedPattern, "removed assertions need a review");
    assert.deepEqual(norm(baseTeam()).team.review.required.includes("scaffolder"), false, "no scaffolder, no default for one");
    assert.match(norm({ ...baseTeam(), roles: { planner: {}, scaffolder: { branch: "^a6g/x-" } } }).problems.join("\n"), /roles\.scaffolder\.branch/);
  });

  test("the factory's own paths", () => {
    for (const path of [
      ".a6g/team.json",
      ".a6g/adapters/gate.sh",
      ".claude/settings.json",
      ".claude/settings.local.json",
      ".claude/hooks/x.mjs",
      ".claude/agents/a.md",
      ".claude/commands/x.md",
      ".claude/skills/deploy/SKILL.md",
      ".claude",
      ".mcp.json",
    ])
      assert.ok(FACTORY_PATH.test(path), path);
    for (const path of ["src/.a6g.ts", "docs/a6g.md", "CLAUDE.md", ".claudex/a"]) assert.ok(!FACTORY_PATH.test(path), path);
  });

  test("a factory path is one in any case and however its letters are written, as a Mac's disk has it", () => {
    const { team } = norm({ roles: { planner: {}, builder: { limit: 1, write: ["*"] } } });
    // The long s and the Kelvin sign are s and k to the disk.
    for (const path of [
      ".A6G/release.json",
      ".a6G/run/state/x.json",
      ".Claude/settings.json",
      ".CLAUDE",
      ".MCP.json",
      ".mcp.j\u017fon",
      ".mcp\u200d.json",
    ]) {
      assert.ok(factoryPath(path), path);
      assert.ok(factoryWrite(team, "builder", path), path);
    }
    assert.ok(factoryWrite(team, "planner", ".A6G/lessons.md"), "nor does its own lane open another spelling");
    assert.ok(!factoryWrite(team, "planner", ".a6g/lessons.md"));
    for (const path of ["src/.A6G.ts", "docs/A6G.md", ".Claudex/a"]) assert.ok(!factoryPath(path), path);
  });

  test("only a lane rule that names a factory file opens it", () => {
    const { team } = norm({ roles: { planner: {}, builder: { limit: 1, write: ["^src/", "\\.json$", "\\.md$", "^\\.claude/agents/notes\\.md$"] } } });
    assert.ok(!factoryWrite(team, "planner", ".a6g/lessons.md"), "the planner's default lane names its lessons");
    assert.ok(!factoryWrite(team, "planner", ".a6g/decisions.md"), "and its decisions");
    assert.ok(factoryWrite(team, "planner", ".a6g/direction.md"), "but not the operator's direction");
    assert.ok(factoryWrite(team, "builder", ".a6g/decisions.md"), "nor does a broad rule open the planner's decisions");
    assert.ok(factoryWrite(team, "planner", ".a6g/team.json"));
    for (const path of [".a6g/team.json", ".a6g/brief.md", ".claude/settings.json", ".mcp.json"]) assert.ok(factoryWrite(team, "builder", path), path);
    assert.ok(!factoryWrite(team, "builder", ".claude/agents/notes.md"), "named by the rule itself");
    assert.ok(!factoryWrite(team, "builder", "src/app.ts"), "not a factory path");
  });

  test("loadTeam reads the checkout's file and refuses a broken one", () => {
    const home = makeRepo();
    assert.equal(loadTeam(home).name, "fixture");
    write(home, { ".a6g/team.json": "{ not json" });
    assert.throws(() => loadTeam(home), TeamError);
    write(home, { ".a6g/team.json": { name: "Bad Name", branch: "x" } });
    assert.throws(() => loadTeam(home), /name:/);
    assert.equal(loadTeam(home, { strict: false }).problems.length, 1);
  });
});

test("a settings file's mistakes said in one line name what's wrong, not only the file", () => {
  assert.equal(inShort(new TeamError("team.json", ["roles: none"])), "team.json: roles: none");
  assert.equal(inShort(new TeamError("team.json", ["roles: none", "gate: none"])), "team.json: roles: none (and 1 more)");
  assert.equal(inShort(new Error("it broke\nat a line")), "it broke");
  assert.equal(inShort("said:"), "said:");
});
