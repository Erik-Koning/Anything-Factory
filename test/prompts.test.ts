import { baseTeam, makeRepo, tmp, write } from "./helpers.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { loadTeam } from "../lib/config.ts";
import { articles, CARRIED, compile, newestOf, promptFile, promptStale, writePrompt } from "../lib/prompts.ts";

describe("what a team's map gives its planner", () => {
  const roles = { planner: {}, builder: {}, reviewer: {} };
  const planner = (map?: Record<string, unknown>): string => {
    const home = makeRepo(baseTeam({ board: "tasks", roles }), map ? { ".a6g/handoffs.json": map } : {});
    // Without what differs between any two teams.
    return compile(loadTeam(home), "planner")
      .replace(/<!-- compiled by .* -->/, "")
      .replaceAll(home, "");
  };
  const own = {
    schedules: { prices: { title: "Compare the prices", every: "week", by: "planner", do: ["decide"], brief: "Look at the three shops in the brief." } },
    handoffs: {
      late: { title: "Look at a dropped claim", from: "building", to: "approved", on: "lease.expired", by: "code", do: ["tell planner"] },
    },
  };

  test("is in its rules in every mode, with who says when one is due", () => {
    for (const mode of ["off", "shadow", "half", "on"]) {
      const text = planner({ extends: "flow", mode, ticks: "all", ...own });
      assert.match(text, /\*\*Compare the prices\*\*, .*week.*: .*Look at the three shops in the brief\./, mode);
      const acts = mode === "half" || mode === "on";
      assert.match(text, acts ? /Code tells you as one on a schedule falls due/ : /Nobody tells you when one is due/, mode);
      assert.equal(/\*\*Look at a dropped claim\*\*, when/.test(text), !acts, `${mode}: code's while it acts`);
      assert.match(planner({ extends: "flow", mode, ticks: "quiet", ...own }), /Code tells you as one on a schedule falls due/, `${mode}, quiet ticks`);
    }
  });

  test("and a team with no map reads what it always has", () => {
    const without = planner();
    assert.doesNotMatch(without, /## What code does here/);
    // The schedules every pack has are in the planner's own instructions.
    assert.equal(planner({ extends: "classic" }), without);
    assert.match(planner({ extends: "classic", schedules: { tidy: { every: "week" } } }), /## What code does here/);
  });
});

describe("prompts", () => {
  const home = makeRepo(
    baseTeam({
      finish: "a6g pages done",
      pages: { list: [{ id: "home", path: "/" }] },
      push: { every: "6h" },
      never: [{ rule: "\\bmake\\s+ship\\b", reason: "make ship sends it to customers" }],
    }),
    {
      ".a6g/brief.md": "Build it.\n",
      ".a6g/roles/builder.md": "Builders here use the blue components.\n",
      ".a6g/lessons.md": "- The dev server needs a restart after schema changes.\n",
      ".a6g/direction.md": "# Direction\n\n<!-- starter guidance -->\n\n## When goals conflict\n\n1. The shopper's trust over speed.\n",
      ".a6g/decisions.md": "- Show stock left on the cart? → Yes. Because trust over speed. (planner, ticket 4)\n",
    }
  );
  const team = loadTeam(home);

  test("every role's prompt carries the articles, its lane and its commands", () => {
    const text = articles(team);
    assert.match(text, /Article 1\. Mission/);
    assert.match(text, /Article 12\. Amendment/);
    for (const role of Object.keys(team.roles)) {
      const prompt = compile(team, role);
      assert.ok(prompt.includes(text), `${role}: articles`);
      assert.match(prompt, new RegExp(`You are the \\*\\*${role}\\*\\*`));
      assert.match(prompt, /## Your lane/);
      assert.match(prompt, /`a6g gate \[--quick\]`/);
      assert.match(prompt, /make ship sends it to customers/, `${role}: the team's never rules`);
      assert.doesNotMatch(prompt, /\{\{\w+\}\}/, `${role}: no placeholders`);
    }
  });

  test("only the planner gets the members table, merge and the operator", () => {
    const planner = compile(team, "planner");
    assert.match(planner, /a6g-fixture-builder/);
    assert.match(planner, /`a6g merge <branch> --queue/);
    assert.match(planner, /op@example\.com/);
    assert.match(planner, /at most every 6 h/);
    const builder = compile(team, "builder");
    assert.doesNotMatch(builder, /providerInstanceId/);
    assert.doesNotMatch(builder, /a6g merge/);
    assert.doesNotMatch(builder, /op@example\.com/);
    assert.match(builder, /Never: `\^e2e\/`/);
    assert.match(compile(team, "reviewer"), /a6g verdict review/);
    assert.doesNotMatch(compile(team, "builder"), /a6g verdict review/);
    assert.match(compile(team, "ux-specialist"), /a6g verdict ux/);
    assert.match(compile(team, "reviewer"), /change nothing in it/);
  });

  test("a reviewer's copy is named for its team and gets its own dependencies, never the checkout's", () => {
    const own = loadTeam(
      makeRepo(
        baseTeam({
          worktreeSetup: "pnpm install --frozen-lockfile",
          roles: { planner: {}, builder: {}, reviewer: {}, "security-reviewer": {} },
        })
      )
    );
    for (const role of ["reviewer", "security-reviewer"])
      assert.match(
        compile(own, role),
        /`\/tmp\/review-fixture-<n>` \(other teams' reviewers work in \/tmp too\)\. Give it its own dependencies \(`pnpm install --frozen-lockfile`, run in the copy\), never the team checkout's/
      );
    assert.doesNotMatch(compile(own, "builder"), /\/tmp\/review-/);
  });

  test("the scoring matrix goes to those who score, check or suggest a score; the innovator gets its research commands", () => {
    const withIdeas = loadTeam(
      makeRepo(
        baseTeam({ roles: { planner: {}, builder: {}, reviewer: {}, approver: {}, innovator: { minQueue: 3 } }, priorities: { weights: { pain: 4 } } })
      )
    );
    for (const role of ["planner", "approver", "innovator"]) {
      const prompt = compile(withIdeas, role);
      assert.match(prompt, /## Scoring\n\nEvery proposal is scored 0 to 3/, `${role}: the matrix`);
      assert.match(prompt, /\| `pain` \| nobody misses it \| a minor annoyance \| a job done badly today \| an important job that fails today \|/);
      assert.match(
        prompt,
        /weighted score ÷ 45, the most it could be\) × confidence ÷ size, with this team's weights \(team\.json priorities\): pain 4, reach 2/
      );
    }
    for (const role of ["builder", "reviewer"]) assert.doesNotMatch(compile(withIdeas, role), /## Scoring/, `${role}: no matrix`);
    const planner = compile(withIdeas, "planner");
    assert.match(planner, /Ideas: keep at least 3 features queued that no builder has started/);
    assert.match(planner, /`a6g task pace`/);
    assert.match(
      planner,
      /\| innovator \| `a6g-fixture-innovator` \| `"claude-fable-5-2"` \| `"shared"` \| 1 \| researches users, the market and the product/
    );
    const innovator = compile(withIdeas, "innovator");
    assert.match(innovator, /`a6g task add "<the outcome, in a few words>" --kind feature --body-file <file>/);
    assert.match(innovator, /`a6g request list --all`, `a6g request show <id>`/);
    assert.match(innovator, /`WebSearch`: .*To read a page, ask the Agent tool with `subagent_type: "web-fetch"`/);
    assert.match(innovator, /You file ideas, not work to build/);
    assert.match(innovator, /works to a finish line, so an idea beyond the documents is a change of scope/);
    assert.doesNotMatch(compile(team, "planner"), /Ideas: keep at least/, "no ideas line without an innovator");
    const cycles = loadTeam(makeRepo(baseTeam({ mode: "cycles", roles: { planner: {}, builder: {}, reviewer: {}, innovator: {} } })));
    assert.match(compile(cycles, "innovator"), /beyond the documents is welcome when it follows the direction/);
    assert.match(compile(cycles, "planner"), /Ideas: keep at least 5 features/);
  });

  test("role notes go to their role; lessons go to everyone", () => {
    assert.match(compile(team, "builder"), /blue components/);
    assert.doesNotMatch(compile(team, "reviewer"), /blue components/);
    for (const role of Object.keys(team.roles)) assert.match(compile(team, role), /restart after schema changes/);
    assert.match(compile(team, "builder"), /`\.a6g\/brief\.md`/, "existing docs are listed");
    assert.doesNotMatch(compile(team, "builder"), /`\.a6g\/notes\.md`/, "missing docs aren't");
  });

  test("the direction and the decisions made from it go to everyone, without the starter's comments", () => {
    for (const role of Object.keys(team.roles)) {
      const prompt = compile(team, role);
      assert.match(prompt, /## The operator's direction \(\.a6g\/direction\.md\)[\s\S]*trust over speed/, `${role}: direction`);
      assert.match(prompt, /## Decisions made from it[\s\S]*Show stock left on the cart\? → Yes/, `${role}: decisions`);
      assert.doesNotMatch(prompt, /starter guidance/, `${role}: no HTML comments`);
    }
  });

  test("every role is told how a secret is stored, and who stores it", () => {
    for (const role of Object.keys(team.roles)) assert.match(compile(team, role), /## Secrets\n\n- A secret's value never appears in a command/, role);
    assert.match(compile(team, "builder"), /openssl rand -hex 32 \| npx sst secret set AuthSecret/);
    assert.match(compile(team, "builder"), /\(the planner asks the operator\)/);
    assert.doesNotMatch(compile(team, "planner"), /\(the planner asks the operator\)/);
    assert.match(compile(team, "reviewer"), /You store none: say which one is needed in your report\./);
    assert.doesNotMatch(compile(team, "reviewer"), /npx sst secret set/);
    const none = loadTeam(makeRepo(baseTeam({ policies: { secrets: "deny" } })));
    assert.match(compile(none, "builder"), /This team stores none: the operator sets them\./);
    assert.doesNotMatch(compile(none, "builder"), /npx sst secret set/);
    assert.match(compile(none, "builder"), /## What this team never does[\s\S]*storing secrets through a secret manager/);
  });

  test("a starter direction no one has filled in stays out of the prompts", () => {
    const starter = readFileSync(new URL("../templates/team/direction.md", import.meta.url), "utf8");
    const bare = makeRepo(baseTeam(), { ".a6g/direction.md": starter });
    assert.doesNotMatch(compile(loadTeam(bare), "planner"), /## The operator's direction/);
  });

  test("a prompt goes stale when its sources change", () => {
    const run = tmp("a6g-run-");
    assert.ok(promptStale(team, "builder", run), "missing");
    writePrompt(team, "builder", run);
    assert.ok(!promptStale(team, "builder", run));
    assert.match(readFileSync(promptFile(run, "builder"), "utf8"), /sources [0-9a-f]{16} -->/);
    write(home, { ".a6g/roles/builder.md": "Changed notes.\n" });
    assert.ok(promptStale(team, "builder", run), "role notes changed");
    writePrompt(team, "builder", run);
    for (const files of [
      { ".a6g/direction.md": "# Direction\n\nSpeed first.\n" },
      { ".a6g/decisions.md": "- A → B. Because speed first. (operator, 2026-10-26, ticket 9)\n" },
    ]) {
      const file = Object.keys(files)[0];
      write(home, files);
      assert.ok(promptStale(team, "builder", run), `${file} changed`);
      writePrompt(team, "builder", run);
    }
    write(home, { ".a6g/team.json": baseTeam({ title: "Renamed" }) });
    assert.ok(promptStale(loadTeam(home), "builder", run), "team.json changed");
  });
});

describe("what every member carries stays short", () => {
  // A log of `n` entries, each about `size` characters, numbered so the newest can be told apart.
  const log = (title: string, n: number, size: number) =>
    `# ${title}\n\nWhat the team keeps.\n\n${Array.from({ length: n }, (_, i) => `- Entry ${i + 1}: ${"x".repeat(size)}`).join("\n")}\n`;
  const roles = { planner: {}, builder: {}, reviewer: {}, approver: {} };

  test("the newest entries of a log, whole and in order, up to a budget", () => {
    const text = log("Decisions", 10, 90);
    const newest = newestOf(text, 320);
    assert.deepEqual([newest.kept, newest.left], [3, 7]);
    assert.match(newest.text, /^- Entry 8: x+\n- Entry 9: x+\n- Entry 10: x+$/);
    // An entry that goes on over several lines stays whole; one larger than the budget is still the newest.
    assert.equal(newestOf("- a\n  more of a\n- b\n", 100).text, "- a\n  more of a\n- b");
    assert.deepEqual([newestOf(`- ${"y".repeat(500)}\n`, 10).kept, newestOf("", 10).kept], [1, 0]);
  });

  test("a short decision log goes to everyone whole; a long one only to those who decide, its newest, with the file for the rest", () => {
    const small = loadTeam(makeRepo(baseTeam({ roles }), { ".a6g/decisions.md": log("Decisions", 5, 100) }));
    for (const role of Object.keys(roles)) assert.match(compile(small, role), /- Entry 1: [\s\S]*- Entry 5: /, role);
    const long = loadTeam(makeRepo(baseTeam({ roles }), { ".a6g/decisions.md": log("Decisions", 300, 200) }));
    const builder = compile(long, "builder");
    assert.doesNotMatch(builder, /- Entry \d+:/, "a builder carries none of a long log");
    assert.match(builder, /The team has made 300 decisions, in `\.a6g\/decisions\.md`: your task's brief and notes carry the ones that bear on it/);
    for (const role of ["planner", "approver"]) {
      const prompt = compile(long, role);
      assert.match(prompt, /- Entry 300: /, `${role}: the newest`);
      assert.doesNotMatch(prompt, /- Entry 1: /, `${role}: not the oldest`);
      assert.match(prompt, /The newest \d+ decisions of 300; the \d+ older ones are in `\.a6g\/decisions\.md`: search it/, role);
      const carried = (/## Decisions made from it[\s\S]*?(?=\n## |$)/.exec(prompt)?.[0] ?? "").length;
      assert.ok(carried < CARRIED.decisions + 1000, `${role}: ${carried} characters of decisions`);
    }
  });

  test("lessons past their limit: everyone carries the newest, and the planner is asked to condense them", () => {
    const long = loadTeam(makeRepo(baseTeam({ roles }), { ".a6g/lessons.md": log("Lessons", 200, 120) }));
    for (const role of Object.keys(roles)) {
      const prompt = compile(long, role);
      assert.match(prompt, /The newest \d+ lessons; the \d+ older ones are in `\.a6g\/lessons\.md`/, role);
      assert.match(prompt, /- Entry 200: /, role);
      assert.equal(/Condense them this wake/.test(prompt), role === "planner", role);
    }
    const short = loadTeam(makeRepo(baseTeam({ roles }), { ".a6g/lessons.md": log("Lessons", 3, 50) }));
    assert.doesNotMatch(compile(short, "planner"), /Condense them|The newest/);
  });

  test("a CLAUDE.md past its limit: the planner is asked to move its areas into docs/, and every member to keep it short", () => {
    const long = loadTeam(makeRepo(baseTeam({ roles }), { "CLAUDE.md": `# Rules\n\n${"Area documentation. ".repeat(1500)}\n` }));
    assert.match(compile(long, "planner"), /## CLAUDE\.md is long\n\nThe repository's `CLAUDE\.md` is 30,\d{3} characters/);
    assert.doesNotMatch(compile(long, "builder"), /## CLAUDE\.md is long/);
    assert.match(compile(long, "builder"), /keep it to commands and conventions, and write an area's documentation in `docs\/`/);
    const short = loadTeam(makeRepo(baseTeam({ roles }), { "CLAUDE.md": "# Rules\n\nRun npm test.\n" }));
    assert.doesNotMatch(compile(short, "planner"), /## CLAUDE\.md is long/);
    // Crossing the limit makes the planner's rules stale, so they're compiled again with it.
    const home = makeRepo(baseTeam({ roles }), { "CLAUDE.md": "# Rules\n\nRun npm test.\n" });
    const run = tmp("a6g-run-");
    writePrompt(loadTeam(home), "planner", run);
    write(home, { "CLAUDE.md": `# Rules\n\n${"Area documentation. ".repeat(1500)}\n` });
    assert.ok(promptStale(loadTeam(home), "planner", run));
  });
});

describe("a compiled prompt's sources", () => {
  test("include the compiler, so a reinstalled release that renders differently recompiles", async () => {
    const { readFileSync } = await import("node:fs");
    const source = readFileSync(new URL("../lib/prompts.ts", import.meta.url), "utf8");
    // The hash reads lib/prompts.ts itself; checking the line that does it keeps the guarantee from quietly going.
    assert.match(source, /read\(fileURLToPath\(import\.meta\.url\)\)/);
  });
});
