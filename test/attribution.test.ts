import { tmp } from "./helpers.ts";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { changesSomething, commandsMove, fromCommand, fromPrompt, fromToolUse, promptText, REASON_WORDS, REASONS, toolTask } from "../lib/attribution.ts";
import { collectUsage, transcriptDirs } from "../lib/usage.ts";

describe("what a turn is for, from the message that opens it", () => {
  test("a member's report, the merge queue, a review's brief and the approver's name their task", () => {
    const cases: [string, string | null, string][] = [
      [
        "Delegated task node:delegated-task:command%3Amcp%3A1009%3Adelegate-task%3Ae385 (b1952 · Save the card on checkout) [completed]: | Task #1952 is built",
        "planner",
        "1952",
      ],
      ["Delegated task node:x (sec1952 · The card form's read) [completed]: | VERDICT: pass", "planner", "1952"],
      ["Delegated task node:x (a · Approve #1953: a refund with no receipt) [completed]: | I approved", "planner", "1953"],
      ["merge-queue: a6g/b1952-save-the-card-on-checkout merged at c01a2b8c8. a6g/next was 3287d25. Closed: 1952.", "planner", "1952"],
      ["merge-queue: a6g/b77-the-card refused: the gate failed", "planner", "77"],
      ["Review task 2029 on branch `a6g/b2029-an-order-s-admins-hear` at commit 81aaa32a9 (integration branch `a6g/next`).", "reviewer", "2029"],
      ["Round-2 review of task 1976 on branch `a6g/b1976-after-a-mail-outage` at commit ab813954e", "reviewer", "1976"],
      [
        "Security review, round 2, of task 1976 on branch `a6g/b1976-after` at commit ab813954e. Your round-1 verdict on #1990",
        "security-reviewer",
        "1976",
      ],
      ["Decide on proposal 1974 again (`a6g task show 1974`). You sent it back for its file list only", "approver", "1974"],
      ["Audit journey 881 for the team (`a6g task show 881` and the tasks under it)", "ux-specialist", "881"],
      // However a task is named, case and all; a branch alone; a task before the journey it's in.
      ["Task #1017 needs a second look before it merges.", "reviewer", "1017"],
      ["Review the tester's branch a6g/t-2018-flaky-checkout at 9f8e7d6c5.", "reviewer", "2018"],
      ["A thinking stream on task 1164 (it serves journey #1064).", "planner", "1164"],
      ["A note on the order: 1. #1585 can go first (journey 1066).", "planner", "1585"],
    ];
    for (const [text, role, task] of cases) assert.deepEqual(fromPrompt(text, role), { task, reason: null }, text);
  });

  test("with no task, the reason the turn opened with", () => {
    const cases: [string, string | null, string][] = [
      ["tick (2026-12-13 11:06).", "planner", "tick"],
      ["tick (2026-12-13 11:06), new work: #2070", "planner", "tick"],
      [
        'Start the team, or pick it up where your log leaves off: read the documents your rules list, then work through "Each time you wake".',
        "planner",
        "start",
      ],
      ["Continue where you left off.", "planner", "start"],
      ["This session is being continued from a previous conversation that ran out of context. The summary covers #1950, #1952", "planner", "compaction"],
      ["An innovation pass for the ideas queue (it holds 3: #1502, #2059, #2060; the team keeps at least 5).", "innovator", "ideas"],
      ["A growth pass. The ideas queue is at 3 (#1294, #1295, #1304) and the team keeps 5", "business-lead", "ideas"],
      ["Delegated task node:x (i · Ideas pass: the first month, seat by seat) [completed]: | No new bet", "planner", "ideas"],
      ["UX scoring batch 3. The operator asked that every main page be scored out of 10", "ux-specialist", "audits"],
      ["Audit the nine pages the check after merges says look different since their last UX pass (a6g/next at 90ce6ddb)", "ux-specialist", "audits"],
      ["Delegated task node:x (u · Home and cart pages scored) [completed]: | All pages 8 or more", "planner", "members"],
      ["Decide on the proposals waiting for you (a6g task list, status proposed).", "approver", "proposals"],
      ["Keep the environment healthy: the app didn't answer on its port.", "scaffolder", "environment"],
      ["Something the factory has never said before.", "planner", "other"],
      ["Something the factory has never said before.", null, "other"],
      // A brief that names several tasks is about each in turn: the task each then turns to says which.
      ["You are the approver. Three proposals wait: #2070 (the shop's admins hear the day), #2071", "approver", "proposals"],
      [
        "Review two branches. 1. Task #1017, branch a6g/b1017-save-the-card. 2. Task #1018, branch a6g/b1018-refunds. The blocker fix #1031 needs you after.",
        "reviewer",
        "other",
      ],
    ];
    for (const [text, role, reason] of cases) assert.deepEqual(fromPrompt(text, role), { task: null, reason }, text);
  });

  test("the operator's own message is theirs, about the task it names", () => {
    assert.deepEqual(fromPrompt("From the operator: 1. #1585 can go first (journey 1066).", "planner"), { task: "1585", reason: "operator" });
  });

  test("every reason has words for the operator", () => {
    for (const reason of REASONS) assert.ok(REASON_WORDS[reason].label && REASON_WORDS[reason].means, reason);
  });

  test("a tool's result, Claude Code's own lines and an interruption open no turn", () => {
    assert.equal(promptText([{ type: "tool_result", content: "Review task 12" }]), null);
    assert.equal(promptText("<command-name>/clear</command-name>"), null);
    assert.equal(promptText("<system-reminder>Review task 12</system-reminder>"), null);
    assert.equal(promptText("[Request interrupted by user]"), null);
    assert.equal(promptText("   "), null);
    assert.equal(promptText([{ type: "text", text: "tick (2026-12-13 11:06)." }]), "tick (2026-12-13 11:06).");
  });
});

describe("the task an agent turns to", () => {
  test("by what it shows, moves, approves, reviews or merges, or the member it starts", () => {
    assert.equal(fromCommand("a6g task approve 2070 --note 'fine'"), "2070");
    assert.equal(fromCommand("cd x && a6g task show #77"), "77");
    assert.equal(fromCommand("a6g task status 12 blocked --reason …"), "12");
    assert.equal(fromCommand("a6g merge a6g/b142-save-the-card --queue --closes 142"), "142");
    assert.equal(fromCommand("a6g verdict review a6g/sec88-x approve --sha abc --note ok"), "88");
    assert.equal(fromCommand("git diff a6g/next...a6g/b2029-an-order --stat"), "2029");
    assert.equal(fromCommand("git log a6g/next -3"), null, "the integration branch is no task's");
    assert.equal(fromCommand("a6g task list --status proposed"), null);
    assert.equal(fromToolUse("Bash", { command: "a6g task note 5 'x'" }), "5");
    assert.equal(fromToolUse("mcp__t3-code__delegate_task", { title: "b1952 · Save the card on checkout", prompt: "…" }), "1952");
    assert.equal(fromToolUse("mcp__t3-code__delegate_task", { title: "a · Approve #1953: no admin" }), "1953");
    assert.equal(fromToolUse("Read", { file_path: "/x/a6g/b12-y" }), null);
    assert.equal(
      toolTask([
        { type: "text", text: "a6g task show 1" },
        { type: "tool_use", name: "Bash", input: { command: "a6g task show 9" } },
      ]),
      "9"
    );
    assert.equal(toolTask("no content"), null);
  });

  test("only the planner and the approver move from task to task; a pass stays a pass", () => {
    assert.equal(commandsMove("planner", { task: "12", reason: null }), true);
    assert.equal(commandsMove("planner", { task: null, reason: "compaction" }), true);
    assert.equal(commandsMove("approver", { task: "12", reason: null }), true);
    assert.equal(commandsMove("reviewer", { task: "12", reason: null }), false, "a reviewer reading a related task still reviews its own");
    assert.equal(commandsMove("innovator", { task: null, reason: "ideas" }), false);
    assert.equal(commandsMove("ux-specialist", { task: null, reason: "audits" }), false);
    assert.equal(commandsMove("builder", { task: null, reason: "other" }), true, "a builder told to claim the next task works for the one it takes");
  });
});

describe("each dollar counted for a role and a task or a reason", () => {
  const agent = (name: string) => JSON.stringify({ type: "agent-setting", agentSetting: name });
  const opens = (text: string, branch = "a6g/next") => JSON.stringify({ type: "user", gitBranch: branch, message: { role: "user", content: text } });
  const result = (text: string) => JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "tool_result", content: text }] } });
  const usage = { input_tokens: 1000, output_tokens: 1000 };
  const asks = (id: string, minute: number, command?: string, branch = "a6g/next") =>
    JSON.stringify({
      type: "assistant",
      timestamp: `2026-12-18T10:${String(minute).padStart(2, "0")}:00.000Z`,
      gitBranch: branch,
      message: {
        id,
        model: "claude-opus-5-5",
        usage,
        content: command ? [{ type: "tool_use", name: "Bash", input: { command } }] : [{ type: "text", text: "…" }],
      },
    });
  function world() {
    const root = tmp("a6g-attribution-");
    const projects = join(root, "projects");
    const home = "/Users/x/code/app";
    const worktrees = "/Users/x/.t3/worktrees/app";
    const ours = join(projects, "-Users-x-code-app");
    mkdirSync(ours, { recursive: true });
    return { run: join(root, "run"), projects, home, worktrees, ours, dirs: () => transcriptDirs(home, worktrees, projects) };
  }
  const now = new Date("2026-12-19T12:00:00Z");

  test("the planner's tick, then the task it turns to; a reviewer's brief; an idea pass that reads tasks stays an idea pass", () => {
    const w = world();
    writeFileSync(
      join(w.ours, "planner-session.jsonl"),
      [
        agent("a6g:planner"),
        opens("tick (2026-12-18 10:00)."),
        asks("p1", 0, "a6g task list --status proposed"),
        result("#77 proposed"),
        asks("p2", 1, "a6g task approve 77 --note ok"),
        result("approved"),
        asks("p3", 2),
        opens("This session is being continued from a previous conversation that ran out of context. #77"),
        asks("p4", 3),
        "",
      ].join("\n")
    );
    writeFileSync(
      join(w.ours, "reviewer-session.jsonl"),
      [agent("a6g:reviewer"), opens("Review task 12 on branch `a6g/b12-save` at commit abc."), asks("r1", 5, "a6g task show 9"), asks("r2", 6), ""].join(
        "\n"
      )
    );
    writeFileSync(
      join(w.ours, "innovator-session.jsonl"),
      [agent("a6g:innovator"), opens("An innovation pass for the ideas queue."), asks("i1", 7, "a6g task show 610"), asks("i2", 8), ""].join("\n")
    );
    const [day] = collectUsage({ run: w.run, team: "app", machine: "studio", dirs: w.dirs(), home: w.home, worktrees: w.worktrees, now });
    const by = (role: string) =>
      (day?.rows ?? [])
        .filter((r) => r.role === role)
        .map((r) => [r.task ?? r.reason, r.requests])
        .sort();
    // The tick's first request is the tick's; the one that approves #77, and what follows, #77's; the catch-up after
    // the context filled is its own.
    assert.deepEqual(by("planner"), [
      ["77", 2],
      ["compaction", 1],
      ["tick", 1],
    ]);
    assert.deepEqual(by("reviewer"), [["12", 2]], "a reviewer reading another task still reviews its own");
    assert.deepEqual(by("innovator"), [["ideas", 2]]);
    const planner77 = day?.rows.find((r) => r.role === "planner" && r.task === "77");
    assert.deepEqual(planner77?.sessions, ["planner-"]);
    assert.deepEqual(Object.keys(planner77?.hours ?? {}), ["2026-12-18T10"]);
  });

  test("what a turn is for carries over between reads of a transcript", () => {
    const w = world();
    const file = join(w.ours, "s.jsonl");
    writeFileSync(file, [agent("a6g:planner"), opens("tick (2026-12-18 10:00)."), asks("p1", 0, "a6g task show 5"), ""].join("\n"));
    collectUsage({ run: w.run, team: "app", machine: "studio", dirs: w.dirs(), now });
    writeFileSync(file, `${readFileSync(file, "utf8")}${asks("p2", 1)}\n`);
    const [day] = collectUsage({ run: w.run, team: "app", machine: "studio", dirs: w.dirs(), now });
    assert.deepEqual(
      day?.rows.map((r) => [r.task, r.requests]),
      [["5", 2]]
    );
  });

  test("totals from before are counted again for the days the transcripts still cover; older days keep their rows", () => {
    const w = world();
    mkdirSync(w.run, { recursive: true });
    const old = {
      role: "planner",
      model: "claude-opus-5-5",
      task: null,
      requests: 9,
      input: 9,
      output: 9,
      cacheRead: 0,
      cacheWrite: 0,
      cost: 9,
      unpriced: 0,
    };
    // A usage.json from 0.8.34: no version, a day a month and a half ago and one last week, its cursor at the end.
    writeFileSync(
      join(w.run, "usage.json"),
      JSON.stringify({
        cursors: { [join(w.ours, "planner-session.jsonl")]: { at: 1e9, role: "a6g:planner", seen: [] } },
        days: { "2026-11-01": [old], "2026-12-18": [old] },
      })
    );
    writeFileSync(
      join(w.ours, "planner-session.jsonl"),
      [agent("a6g:planner"), opens("Review task 3 on branch `a6g/b3-x`."), asks("p1", 0), ""].join("\n")
    );
    const days = collectUsage({ run: w.run, team: "app", machine: "studio", dirs: w.dirs(), now });
    assert.deepEqual(
      days.map((d) => [d.day, d.rows.map((r) => [r.task, r.requests])]),
      [["2026-12-18", [["3", 1]]]],
      "last week's day counted again, with what it was for"
    );
    const kept = JSON.parse(readFileSync(join(w.run, "usage.json"), "utf8")) as { version: number; days: Record<string, unknown[]> };
    assert.equal(kept.version, 2);
    assert.deepEqual(kept.days["2026-11-01"], [old], "a day whose transcripts may be gone keeps its rows");
    // Counted once: the next read adds nothing.
    assert.deepEqual(collectUsage({ run: w.run, team: "app", machine: "studio", dirs: w.dirs(), now }), []);
  });
});

test("what the planner only looks at changes nothing; whatever starts, moves or tells does", () => {
  const bash = (command: string) => changesSomething("Bash", { command });
  for (const command of [
    "a6g task list --json | jq length",
    "a6g task show 12",
    "a6g ready",
    "a6g ready --json",
    "a6g council show 4; a6g decision list",
    'a6g log "looked, nothing to do"',
    "git log --oneline -5 && git diff a6g/next...a6g/b1-x",
    "cat .a6g/brief.md",
  ])
    assert.equal(bash(command), false, command);
  for (const command of [
    "a6g task approve 12",
    "cd /x && a6g merge a6g/b1-x --queue",
    "a6g ready --file",
    "a6g council open 4 --topic x",
    "git -C /x commit -m y",
    "a6g task show 12; a6g task note 12 'look again'",
  ])
    assert.equal(bash(command), true, command);
  for (const tool of ["Read", "Grep", "mcp__t3-code__t3_thread_read"]) assert.equal(changesSomething(tool, {}), false, tool);
  for (const tool of ["Edit", "Write", "mcp__t3-code__delegate_task", "mcp__t3-code__t3_thread_interrupt"])
    assert.equal(changesSomething(tool, {}), true, tool);
});
