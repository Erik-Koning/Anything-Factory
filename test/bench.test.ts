// The test bench (lib/bench.ts, lib/commands/bench.ts): its cases and where they come from, how a finding is known for a
// defect, the cap on what a run spends, and the command from end to end. No Claude session is started: runs go to a
// function made here, or to a stand-in `claude` first on PATH that writes down how it was called.
import { a6g, baseTeam, bash, commit, git, holds, makeRepo, tmp, write } from "./helpers.ts";
import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { userInfo } from "node:os";
import { delimiter, join } from "node:path";
import { describe, test } from "node:test";
import {
  askFor,
  type BenchRun,
  byChance,
  type Case,
  caseCap,
  casesFrom,
  compareRuns,
  type Defect,
  isDefect,
  parseCases,
  runCases,
  type Runner,
  score,
  wordsOf,
} from "../lib/bench.ts";
import { addressOf, BROWSER_TOOLS, browserServers, noApp, runningCase } from "../lib/bench-app.ts";
import { branchEnvs } from "../lib/branch-env.ts";
import { browserProblem } from "../lib/browser.ts";
import { scratchCopy } from "../lib/commands/bench.ts";
import { loadTeam, type RawTeam } from "../lib/config.ts";
import { fileStore } from "../lib/tasks/files.ts";
import { newTask, type Task } from "../lib/tasks/model.ts";

// HOME is an empty folder in the tests; the browser's cache is in the real one.
if (process.platform === "darwin") process.env.PLAYWRIGHT_BROWSERS_PATH ??= join(userInfo().homedir, "Library", "Caches", "ms-playwright");
const noBrowser = browserProblem();

const SHA = "a".repeat(40);
const defect = (id: string, fields: Partial<Defect> = {}): Defect => ({
  id,
  what: `defect ${id}`,
  files: ["src/orders/total.ts"],
  words: ["total", "cent", "rounding"],
  ...fields,
});
const finds = (id: string, ...defects: Defect[]): Case => ({ id, commit: SHA, scope: "src/orders", defects });
const run = (id: string, cases: BenchRun["cases"]): BenchRun => ({
  id,
  at: "2026-12-01T10:00:00.000Z",
  role: "reviewer",
  model: "m",
  prompt: { from: "its own", hash: "x" },
  cap: 10,
  spent: 0,
  cases,
});
const ran = (id: string, findings: { what: string; file?: string }[], cost = 1) => ({ case: id, findings, cost, seconds: 1 });
const TOTAL = { what: "The total is a cent off because each line is rounded first", file: "src/orders/total.ts" };

describe("cases", () => {
  test("a file that doesn't hold up says everything that's wrong with it", () => {
    const work = { id: "menu", commit: "9b1d77c", ask: "Show a message", done: "npm test" };
    assert.equal(parseCases({ cases: [finds("t1", defect("1")), work] }).length, 2);
    const wrong = (value: unknown): string => {
      try {
        parseCases(value);
        return "fine";
      } catch (error) {
        return (error as Error).message;
      }
    };
    assert.match(wrong([]), /it holds \{ "cases"/);
    assert.match(wrong({ cases: [{ ...work, id: "a b" }] }), /"id" is a short name/);
    assert.match(wrong({ cases: [{ ...work, commit: "main" }] }), /menu: "commit" is the id of the commit before the fix/);
    assert.match(wrong({ cases: [work, work] }), /there are two of it/);
    assert.match(wrong({ cases: [{ ...work, defects: [defect("1")] }] }), /either "defects".* or "done"/);
    assert.match(wrong({ cases: [{ ...finds("t1", defect("1")), ask: "Find the cent" }] }), /never what for/);
    assert.match(wrong({ cases: [finds("t1", defect("1")), finds("t2", defect("1"))] }), /defect 1 is in the file twice/);
    assert.match(wrong({ cases: [finds("t1", defect("1", { words: [] }))] }), /"words" lists the words/);
    assert.match(wrong({ cases: [{ ...work, model: "opus" }] }), /"model" isn't part of a case/);
  });

  test("come from finished bugs: what was merged together is one case, and what can't be told is left out, with why", () => {
    const bug = (id: string, fields: Partial<Task> = {}): Task => ({
      ...newTask({ team: "fixture", title: `The total is a cent out, number ${id}`, kind: "bug", status: "done", by: "planner" }),
      id,
      version: 1,
      sha: "merge1",
      ...fields,
    });
    const changed: Record<string, string[]> = {
      merge1: ["src/orders/total.ts", "test/total.test.ts"],
      merge2: ["test/only.test.ts"],
      merge3: Array.from({ length: 9 }, (_, i) => `src/f${i}.ts`),
    };
    const { cases, skipped } = casesFrom(
      [
        bug("1"),
        bug("2"),
        bug("3", { sha: "merge2" }),
        bug("4", { sha: "merge3" }),
        bug("5", { sha: "gone" }),
        bug("6", { sha: null }),
        bug("7", { status: "approved" }),
        bug("8", { kind: "feature" }),
        bug("9"),
        bug("10", { title: "It broke", body: "" }),
      ],
      { before: (sha) => (changed[sha] ? SHA : null), changed: (sha) => changed[sha] ?? [] },
      [finds("mine", defect("9"))]
    );
    assert.equal(cases.length, 1);
    assert.equal(cases[0]?.id, "t1");
    assert.equal(cases[0]?.scope, "src/orders");
    assert.deepEqual(
      cases[0]?.defects?.map((d) => [d.id, d.files]),
      [
        ["1", ["src/orders/total.ts"]],
        ["2", ["src/orders/total.ts"]],
      ],
      "both of what one merge fixed; the one in the file already isn't made again"
    );
    assert.deepEqual(
      skipped.map(({ id }) => id),
      ["3", "4", "5", "6", "10"]
    );
    assert.doesNotThrow(() => parseCases({ cases }));
    assert.deepEqual(wordsOf("The total is a cent out", "Rounding each line first.\n\nLater words"), ["total", "cent", "rounding", "line", "first"]);
  });

  test("the role is told where to look and never what for", () => {
    const ask = askFor(finds("t1", defect("1")));
    assert.match(ask, /Where to look: src\/orders\./);
    assert.doesNotMatch(ask, /cent|total/);
    assert.match(askFor({ id: "m", commit: SHA, ask: "Show a message", done: "npm test" }), /^Show a message/);
  });
});

describe("the score", () => {
  test("a finding is a defect by its place and its words", () => {
    const known = defect("1");
    assert.equal(isDefect(TOTAL, known), true);
    assert.equal(isDefect({ ...TOTAL, file: "./src/orders/total.ts:12" }, known), true);
    assert.equal(isDefect({ ...TOTAL, file: "/tmp/copy/code/src/orders/total.ts" }, known), true);
    assert.equal(isDefect({ ...TOTAL, file: "src/menu.ts" }, known), false, "the same words elsewhere are another thing");
    assert.equal(isDefect({ what: "The total has no label", file: "src/orders/total.ts" }, known), false, "one word isn't enough");
    assert.equal(isDefect({ what: "The total is a cent off" }, known), false, "with no place, it takes three");
    assert.equal(isDefect({ what: TOTAL.what }, known), true);
    assert.equal(isDefect({ ...TOTAL, file: "src/orders/total.ts" }, defect("1", { files: ["src/orders/"] })), true, "a folder will do");
  });

  test("said twice it counts once, another case's defect isn't held against the run, and the rest is", () => {
    const cases = [finds("t1", defect("1")), finds("t2", defect("2", { files: ["src/menu.ts"], words: ["menu", "empty", "day"] }))];
    const scored = score(
      run("r1", [
        ran("t1", [
          TOTAL,
          { ...TOTAL, what: "Rounding makes the total wrong" },
          { what: "An empty day shows no menu", file: "src/menu.ts" },
          { what: "x", file: "y" },
        ]),
      ]),
      cases
    );
    assert.deepEqual(scored.found, ["1"]);
    assert.equal(scored.unknown, 1);
    assert.equal(scored.cases[0]?.elsewhere.length, 1);
    assert.equal(scored.defects, 1);
  });

  test("two runs are compared over the cases both answered, with what chance would do", () => {
    const cases = [finds("t1", defect("1")), finds("t2", defect("2")), finds("t3", defect("3"))];
    const a = run("r1", [ran("t1", [TOTAL], 2), ran("t2", []), ran("t3", [TOTAL])]);
    const b = run("r2", [ran("t1", []), ran("t2", [TOTAL]), { ...ran("t3", []), problem: "out of money" }]);
    const c = compareRuns(a, b, cases);
    assert.deepEqual(c.shared, ["t1", "t2"]);
    assert.deepEqual([c.onlyA, c.onlyB], [["#1"], ["#2"]]);
    assert.equal(c.a.cost, 3);
    assert.equal(c.chance, 1);
    assert.equal(byChance(0, 0), 1);
    assert.equal(byChance(0, 5), 0.0625);
    assert.ok(byChance(1, 9) < 0.05);
  });
});

describe("a run", () => {
  const copy = () => ({ dir: "/nowhere", remove: () => {} });
  const cases = ["t1", "t2", "t3", "t4"].map((id) => finds(id, defect(id)));
  const job = { role: "reviewer", model: "m", instructions: "look" };

  test("never starts a case the money isn't there for, and counts a cost it can't tell as the whole of it", async () => {
    const caps: number[] = [];
    const dear: Runner = async ({ cap }) => (caps.push(cap), { findings: [], cost: null });
    const result = await runCases(cases, job, { cap: 4, runner: dear, copy, check: () => true });
    assert.ok(
      caps.every((cap) => cap <= 3),
      `no case may have more than three shares: ${caps.join(" ")}`
    );
    assert.ok(caps.reduce((sum, cap) => sum + cap, 0) <= 4);
    assert.ok(result.spent <= 4);
    assert.match(result.stopped ?? "", /the \$4 was spent after \d of 4 cases/);
    assert.equal(caseCap(4, 4, 4), 0);
  });

  test("goes on past a case that fails, and stops at one that never started", async () => {
    let n = 0;
    const flaky: Runner = async () => (n++ === 0 ? { findings: [], cost: 0.1, problem: "no answer" } : { findings: [TOTAL], cost: 0.1 });
    const result = await runCases(cases, job, { cap: 4, runner: flaky, copy, check: () => true });
    assert.equal(result.cases.length, 4);
    assert.equal(result.cases[0]?.problem, "no answer");
    const signedOut: Runner = async () => ({ findings: [], cost: 0, problem: "not signed in" });
    const none = await runCases(cases, job, { cap: 4, runner: signedOut, copy, check: () => true });
    assert.equal(none.cases.length, 1);
    assert.equal(none.stopped, "not signed in");
    const lost = await runCases(cases, job, {
      cap: 4,
      runner: async () => ({ findings: [], cost: 0.1 }),
      copy: () => {
        throw new Error("no such commit");
      },
      check: () => true,
    });
    assert.equal(lost.cases.length, 4, "a commit that isn't there is that case's trouble");
    assert.equal(lost.spent, 0);
  });

  test("a case of work is done when its command says so", async () => {
    const work: Case[] = [{ id: "menu", commit: SHA, ask: "Show a message", done: "npm test" }];
    const seen: string[] = [];
    const does: Runner = async ({ works }) => (seen.push(String(works)), { findings: [], cost: 0.1 });
    const result = await runCases(work, job, { cap: 1, runner: does, copy, check: (command) => (seen.push(command), true) });
    assert.deepEqual(seen, ["true", "npm test"]);
    assert.deepEqual(score(run("r1", result.cases), work).done, ["menu"]);
  });
});

// A stand-in for Claude Code: writes down its arguments, what it was asked and what it could see, and answers.
function fakeClaude(answer: unknown): { path: string; calls: () => { args: string[]; ask: string; files: string[]; env: string[] }[] } {
  const dir = tmp("a6g-claude-");
  const log = join(dir, "calls.jsonl");
  writeFileSync(
    join(dir, "claude"),
    `#!${process.execPath}
const { appendFileSync, readdirSync, readFileSync } = require("node:fs");
appendFileSync(${JSON.stringify(log)}, JSON.stringify({
  args: process.argv.slice(2),
  ask: readFileSync(0, "utf8"),
  files: readdirSync(".", { recursive: true }).map(String).sort(),
  env: Object.keys(process.env).filter((name) => name.startsWith("A6G_")),
}) + "\\n");
console.log(${JSON.stringify(JSON.stringify(answer))});
`
  );
  chmodSync(join(dir, "claude"), 0o755);
  return {
    path: `${dir}${delimiter}${process.env.PATH}`,
    calls: () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : []).filter(Boolean).map((line) => JSON.parse(line) as never),
  };
}

describe("a6g bench", () => {
  test("from a team's finished bugs to two runs compared, on copies without the fix", { timeout: 120_000 }, async () => {
    const home = makeRepo(baseTeam({ board: "tasks", tasks: { store: "files" } }), {
      "src/orders/total.ts": "export const total = (lines) => lines.map(Math.round).reduce((a, b) => a + b);\n",
      ".npmrc": "token\n",
    });
    const run = tmp("a6g-run-");
    const before = git(home, "rev-parse", "HEAD");
    git(home, "checkout", "-q", "-b", "a6g/b1-total");
    commit(home, { "src/orders/total.ts": "export const total = (lines) => Math.round(lines.reduce((a, b) => a + b));\n" }, "round once");
    git(home, "checkout", "-q", "a6g/next");
    git(home, "merge", "-q", "--no-ff", "-m", "Merge a6g/b1-total", "a6g/b1-total");
    const merge = git(home, "rev-parse", "--short", "HEAD");
    await fileStore(run, "fixture").tasks.create({
      ...newTask({ team: "fixture", title: "The total is a cent out from rounding", kind: "bug", status: "done", by: "planner" }),
      sha: merge,
    });
    const claude = fakeClaude({
      is_error: false,
      subtype: "success",
      total_cost_usd: 0.4,
      structured_output: { findings: [TOTAL, { what: "x", file: "y" }] },
    });
    const as = { cwd: home, env: { A6G_RUN: run, PATH: claude.path } };

    assert.match((await a6g(["bench", "run", "--role", "reviewer", "--spend", "5"], as)).out, /no cases: a6g bench import makes them/);
    const imported = await a6g(["bench", "import"], as);
    assert.equal(imported.code, 0, imported.out);
    assert.match(imported.out, /1 new case \(1 defect\)/);
    const made = JSON.parse(readFileSync(join(home, ".a6g", "bench.json"), "utf8")) as { cases: Case[] };
    assert.equal(made.cases[0]?.commit, before);
    assert.match((await a6g(["bench", "import"], as)).out, /0 new cases.*beside the 1 there/);

    // Without a cap it says what it would do, and starts nothing.
    const dry = await a6g(["bench", "run", "--role", "reviewer"], as);
    assert.equal(dry.code, 2);
    assert.match(dry.out, /1 case, one session each: the reviewer on claude-opus.*say how much it may, --spend/s);
    for (const [args, why] of [
      [["--role", "walker", "--spend", "5"], /a walker needs the app running.*gives branches no environment of their own/],
      [["--role", "planner", "--spend", "5"], /--role: reviewer/],
      [["--spend", "5"], /which role/],
      [["--role", "reviewer", "--spend", "lots"], /--spend: dollars/],
      [["--role", "reviewer", "--spend", "0"], /--spend: dollars/],
      [["--role", "reviewer", "--cases", "t9", "--spend", "5"], /no case t9/],
    ] as const) {
      const refused = await a6g(["bench", "run", ...args], as);
      assert.equal(refused.code, 2, refused.out);
      assert.match(refused.out, why);
    }
    assert.deepEqual(claude.calls(), [], "nothing was started by any of them");

    const first = await a6g(["bench", "run", "--role", "reviewer", "--spend", "5"], as);
    assert.equal(first.code, 0, first.out);
    assert.match(first.out, /r1: found 1 of 1 defect, 1 that aren't known defects, \$0\.40, \$0\.40 a defect/);
    const [call] = claude.calls();
    assert.ok(call);
    assert.ok(call.files.includes("src/orders/total.ts"));
    assert.ok(!call.files.some((file) => /^\.a6g|^\.git|^\.npmrc/.test(file)), `no history, no team notes, no secrets files: ${call.files.join(" ")}`);
    assert.deepEqual(call.env, [], "a team's variables don't reach it");
    const value = (flag: string): string | undefined => call.args[call.args.indexOf(flag) + 1];
    for (const flag of ["-p", "--restricted", "--strict-mcp-config", "--no-session-persistence"]) assert.ok(call.args.includes(flag), flag);
    assert.equal(value("--tools"), "Read,Grep,Glob");
    assert.equal(value("--permission-mode"), "dontAsk");
    assert.equal(value("--max-budget-usd"), "4.50");
    assert.match(value("--append-system-prompt") ?? "", /You are the reviewer[\s\S]*You're being tried on a copy/);
    assert.doesNotMatch(`${call.ask}${call.args.join(" ")}`, /a cent out from rounding/, "the answer isn't in the question");

    // Another prompt, that finds nothing.
    const quiet = fakeClaude({ is_error: false, total_cost_usd: 0.1, structured_output: { findings: [] } });
    write(home, { "other.md": "Look twice.\n" });
    const second = await a6g(["bench", "run", "--role", "reviewer", "--prompt", "other.md", "--model", "sonnet", "--spend", "5"], {
      ...as,
      env: { ...as.env, PATH: quiet.path },
    });
    assert.equal(second.code, 0, second.out);
    assert.match(quiet.calls()[0]?.args.join(" ") ?? "", /--model claude-sonnet.*Look twice\./s);
    const compared = await a6g(["bench", "compare", "r1", "r2"], as);
    assert.equal(compared.code, 0, compared.out);
    assert.match(compared.out, /Over the 1 case both answered[\s\S]*only r1: #1\nonly r2: nothing[\s\S]*nearly always: too often to go by/);
    const shown = await a6g(["bench", "show", "r2"], as);
    assert.match(shown.out, /missed {2}#1 The total is a cent out from rounding/);
    assert.match((await a6g(["bench", "show", "r1"], as)).out, /not a known defect {3}y x/);

    // Words put right score the runs there are again.
    const [only] = made.cases;
    assert.ok(only?.defects?.[0]);
    only.defects[0].words = ["discount", "voucher"];
    write(home, { ".a6g/bench.json": { cases: [only] } });
    assert.match((await a6g(["bench", "show"], as)).out, /r1 [\s\S]*found 0 of 1 defect, 2 that aren't known/);
  });

  test("a session that ends badly is no answer, and one that never started stops the run", async () => {
    const home = makeRepo(baseTeam({ board: "tasks", tasks: { store: "files" } }));
    const at = git(home, "rev-parse", "HEAD");
    write(home, {
      ".a6g/bench.json": {
        cases: [
          { ...finds("t1", defect("1")), commit: at },
          { ...finds("t2", defect("2")), commit: at },
        ],
      },
    });
    const run = (answer: unknown) => a6g(["bench", "run", "--role", "reviewer", "--spend", "2"], { cwd: home, env: { PATH: fakeClaude(answer).path } });
    const signedOut = await run({ is_error: true, subtype: "success", result: "Not logged in", total_cost_usd: 0 });
    assert.equal(signedOut.code, 1, signedOut.out);
    assert.match(signedOut.out, /t1: claude: Not logged in, \$0\.00\nstopped: claude: Not logged in/);
    assert.doesNotMatch(signedOut.out, /t2:/);
    const cut = await run({ is_error: true, subtype: "error_max_budget_usd", total_cost_usd: 0.9 });
    assert.match(cut.out, /t1: claude: error_max_budget_usd, \$0\.90/);
    assert.match(cut.out, /2 cases gave no answer/);
  });

  test("a copy is taken away again, also when it can't be made", () => {
    const home = makeRepo();
    const { dir, remove } = scratchCopy(home, git(home, "rev-parse", "HEAD"));
    assert.ok(existsSync(join(dir, "src/app.ts")));
    assert.ok(!existsSync(join(dir, ".a6g")));
    remove();
    assert.ok(!existsSync(join(dir, "..")));
    assert.throws(() => scratchCopy(home, "b".repeat(40)), /isn't in/);
  });

  test("it's the operator's: an agent on a team is refused, by the guard and by the command", async () => {
    const home = makeRepo(baseTeam({ board: "tasks" }));
    await holds([
      bash(home, "planner", "a6g bench run --role reviewer --spend 5", "refuse"),
      bash(home, "builder", "a6g bench show", "refuse"),
      bash(home, "reviewer", "echo '{}' > .a6g/bench.json", "refuse"),
    ]);
    const said = await a6g(["bench", "run", "--role", "reviewer", "--spend", "5"], {
      cwd: home,
      env: { A6G_TEAM: "fixture", A6G_ROLE: "planner", A6G_HOME_DIR: home },
    });
    assert.notEqual(said.code, 0);
    assert.match(said.out, /bench is the operator's/);
  });
});

// --- Walkers ---------------------------------------------------------------------------------------------------------

// A shop whose page says a total: a cent out at first, and put right by the last commit. Its environment is a script, so
// no container is started.
const SERVER = (total: string): string =>
  `import { createServer } from "node:http";\ncreateServer((q, r) => r.setHeader("content-type", "text/html").end("<h1>Basket</h1><p>The total is ${total}</p>")).listen(Number(process.env.APP_PORT), "127.0.0.1");\n`;
const UP = `case "$1" in
up) (cd "$A6G_ENV_TREE" && exec node server.mjs) >/dev/null 2>&1 & echo $! > "$A6G_ENV_TREE/../pid" ;;
down) kill "$(cat "$A6G_ENV_TREE/../pid")" 2>/dev/null || true ;;
esac
`;
function shop(perBranch: Record<string, unknown> = {}): { home: string; before: string } {
  const environment = { perBranch: { script: "sh scripts/env.sh", ports: ["APP_PORT"], range: "42300-42319", ...perBranch } };
  const home = makeRepo(
    baseTeam({ board: "tasks", tasks: { store: "files" }, environment, pages: { appUrl: "http://localhost:3999" } } as unknown as RawTeam),
    { "server.mjs": SERVER("10.01, a cent out"), "scripts/env.sh": UP }
  );
  const before = git(home, "rev-parse", "HEAD");
  commit(home, { "server.mjs": SERVER("10.00") }, "The total is right");
  return { home, before };
}
const WALK = { persona: "someone ordering lunch on a train", goal: "see what the basket comes to" };
// A stand-in for Claude that opens the app it's told of, and says what the page said.
function fakeWalker(): { path: string; calls: () => { args: string[]; ask: string; files: string[]; servers: string; settings: string }[] } {
  const dir = tmp("a6g-claude-");
  const log = join(dir, "calls.jsonl");
  writeFileSync(
    join(dir, "claude"),
    `#!${process.execPath}
const { appendFileSync, readdirSync, readFileSync } = require("node:fs");
const args = process.argv.slice(2);
const ask = readFileSync(0, "utf8");
const servers = readFileSync(args[args.indexOf("--mcp-config") + 1], "utf8");
const settings = readFileSync(JSON.parse(servers).mcpServers.app.args.at(-1), "utf8");
appendFileSync(${JSON.stringify(log)}, JSON.stringify({ args, ask, servers, settings, files: readdirSync(".") }) + "\\n");
fetch(/http:\\/\\/localhost:\\d+/.exec(ask)[0]).then((r) => r.text()).then((said) => {
  const findings = said.includes("cent") ? [{ what: "I saw " + said.replace(/<[^>]+>/g, " ") + ", which rounding would explain", page: "/basket" }] : [];
  console.log(JSON.stringify({ is_error: false, total_cost_usd: 0.3, structured_output: { findings } }));
});
`
  );
  chmodSync(join(dir, "claude"), 0o755);
  return {
    path: `${dir}${delimiter}${process.env.PATH}`,
    calls: () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : []).filter(Boolean).map((line) => JSON.parse(line) as never),
  };
}

describe("a6g bench, for a walker", () => {
  test("where the app answers is worked out, or asked for", () => {
    const team = (perBranch: Record<string, unknown>) => ({ team: loadTeam(shop(perBranch).home) });
    assert.equal(noApp(team({}), undefined), null, "its one port");
    assert.equal(addressOf({ ports: { APP_PORT: 42301 } }, undefined), "http://localhost:42301");
    const two = team({ ports: ["API_PORT", "APP_PORT"] });
    assert.match(noApp(two, undefined) ?? "", /has the ports API_PORT, APP_PORT: say it in \.a6g\/bench\.json, as "app"/);
    assert.equal(noApp(two, "http://127.0.0.1:${APP_PORT}/shop"), null);
    assert.equal(addressOf({ ports: { API_PORT: 1, APP_PORT: 2 } }, "http://127.0.0.1:${APP_PORT}/shop"), "http://127.0.0.1:2/shop");
    assert.match(noApp(two, "http://localhost:${WEB_PORT}") ?? "", /WEB_PORT isn't one of/);
    assert.match(noApp({ team: loadTeam(makeRepo()) }, undefined) ?? "", /gives branches no environment of their own/);
  });

  test("a case says who walks and what for; the import takes the goal from the bug's journey", () => {
    const wrong = (value: unknown): string => {
      try {
        parseCases(value);
        return "fine";
      } catch (error) {
        return (error as Error).message;
      }
    };
    const c = finds("t1", defect("1"));
    assert.equal(wrong({ app: "http://localhost:${APP_PORT}", cases: [{ ...c, walk: { ...WALK, device: "desktop" } }] }), "fine");
    assert.match(wrong({ app: "the app", cases: [c] }), /"app" is where the app answers/);
    assert.match(wrong({ cases: [{ ...c, walk: { goal: "x" } }] }), /"walk" has a "persona"/);
    assert.match(wrong({ cases: [{ ...c, walk: { ...WALK, device: "watch", as: "x" } }] }), /"as" isn't part of one\n.*"device" is phone or desktop/);
    assert.match(wrong({ cases: [{ id: "w", commit: SHA, ask: "x", done: "true", walk: WALK }] }), /"walk" goes with "defects"/);

    const task = (id: string, fields: Partial<Task>): Task =>
      ({ ...newTask({ team: "t", title: "x", kind: "bug", status: "approved", by: "planner" }), id, ...fields }) as Task;
    const { cases } = casesFrom(
      [
        task("3", { kind: "journey", title: "Order lunch from the menu" }),
        task("4", { title: "The total is a cent out", status: "done", sha: "m1", parent: "3" }),
        task("5", { title: "The export stops halfway", status: "done", sha: "m2" }),
      ],
      { before: () => SHA, changed: () => ["src/a.ts"] }
    );
    assert.deepEqual(
      cases.map((one) => one.walk?.goal),
      ["Order lunch from the menu", undefined]
    );
    assert.doesNotMatch(askFor(cases[0] as Case, "http://localhost:1"), /a cent out|src\/a/, "neither the answer nor the code is in the question");
  });

  test(
    "each case runs as it was, in an environment that goes again, and what the walker says is matched",
    { skip: noBrowser ?? false, timeout: 120_000 },
    async () => {
      const { home, before } = shop();
      const now = git(home, "rev-parse", "HEAD");
      const run = tmp("a6g-run-");
      const claude = fakeWalker();
      const as = { cwd: home, env: { A6G_RUN: run, PATH: claude.path } };
      const total = defect("41", { files: ["server.mjs"] });
      write(home, {
        ".a6g/bench.json": {
          cases: [
            { id: "t41", commit: before, scope: "server.mjs", defects: [total], walk: WALK },
            // The same page once it's put right, where there's nothing to find.
            { id: "fixed", commit: now, scope: "server.mjs", defects: [defect("42")], walk: { ...WALK, device: "desktop" } },
            { id: "export", commit: before, scope: "server.mjs", defects: [defect("43")] },
          ],
        },
      });
      const done = await a6g(["bench", "run", "--role", "walker", "--spend", "5"], as);
      assert.equal(done.code, 0, done.out);
      assert.match(done.out, /left out, with no "walk" in them: export/);
      assert.match(done.out, /r1: found 1 of 2 defects, 0 that aren't known defects/);
      assert.match((await a6g(["bench", "show", "r1"], as)).out, /found {3}#41[\s\S]*missed {2}#42/);

      const [first, second] = claude.calls();
      assert.ok(first && second);
      const value = (flag: string): string => first.args[first.args.indexOf(flag) + 1] ?? "";
      assert.equal(value("--tools"), "Read");
      assert.equal(value("--allowedTools"), ["Read", ...BROWSER_TOOLS].join(","));
      assert.ok(first.args.includes("--strict-mcp-config") && first.args.includes("--restricted"));
      assert.match(value("--append-system-prompt"), /You are the walker[\s\S]*You're being tried on your own, on an app as it once was/);
      assert.deepEqual(first.files, [], "none of the code is where it is");
      assert.match(first.ask, /someone ordering lunch on a train[\s\S]*a phone, 390 by 844/);
      assert.match(second.ask, /a desktop, 1440 by 900/);
      const settings = JSON.parse(first.settings) as { browser: { contextOptions: { isMobile: boolean } }; network: { blockedOrigins: string[] } };
      assert.equal(settings.browser.contextOptions.isMobile, true);
      assert.deepEqual(settings.network.blockedOrigins, ["http://localhost:3999"], "the team's own app has the fix");

      assert.deepEqual(branchEnvs(run), []);
      assert.equal(git(home, "for-each-ref", "refs/heads/a6g-bench"), "");
      assert.equal(git(home, "worktree", "list").split("\n").length, 1);
      await assert.rejects(fetch(/http:\/\/localhost:\d+/.exec(first.ask)?.[0] ?? ""));
    }
  );

  test("an app that doesn't come up is that case's trouble, and leaves nothing behind", { skip: noBrowser ?? false, timeout: 60_000 }, async () => {
    const { home, before } = shop({ script: "sh -c 'test $1 = down' sh" });
    const run = tmp("a6g-run-");
    const claude = fakeWalker();
    write(home, { ".a6g/bench.json": { cases: [{ id: "t41", commit: before, defects: [defect("41")], walk: WALK }] } });
    const { code, out } = await a6g(["bench", "run", "--role", "walker", "--spend", "5"], { cwd: home, env: { A6G_RUN: run, PATH: claude.path } });
    assert.equal(code, 1, out);
    assert.match(out, /t41: the script's up failed.*\$0\.00/s);
    assert.deepEqual(claude.calls(), []);
    assert.deepEqual(branchEnvs(run), []);
    assert.equal(git(home, "for-each-ref", "refs/heads/a6g-bench"), "");
  });

  test("on a team of several machines it's this one's alone, and what a run that was cut off left is cleared", async () => {
    const { home, before } = shop();
    git(home, "update-ref", "refs/heads/a6g-bench/r0-t9", before);
    const team = loadTeam(home);
    const place = { home, run: tmp("a6g-run-"), team: { ...team, tasks: { ...team.tasks, store: "mongo" as const, lead: "studio" } } };
    const { app, remove } = await runningCase(place, { commit: before, name: "r1-t41", app: undefined, say: () => {} });
    try {
      assert.match(await (await fetch(app)).text(), /a cent out/);
      assert.equal(git(home, "for-each-ref", "--format=%(refname:short)", "refs/heads/a6g-bench"), "a6g-bench/r1-t41");
    } finally {
      await remove();
    }
    assert.equal(git(home, "for-each-ref", "refs/heads/a6g-bench"), "");
    await assert.rejects(runningCase(place, { commit: "b".repeat(40), name: "r1-x", app: undefined, say: () => {} }), /isn't in/);
  });

  test(
    "the browser it's given is the factory's own, and opens the app but not the team's or a file",
    { skip: noBrowser ?? false, timeout: 60_000 },
    async () => {
      const { home } = shop();
      const dir = join(tmp("a6g-walk-"), "walk");
      write(dir, { ".keep": "" });
      const { command, args } = (
        JSON.parse(readFileSync(browserServers({ home, team: loadTeam(home) }, dir, "phone"), "utf8")) as {
          mcpServers: { app: { command: string; args: string[] } };
        }
      ).mcpServers.app;
      const app = createServer((_, response) => response.setHeader("content-type", "text/html").end("<h1>Basket</h1><p>The total is 10.01</p>"));
      await new Promise<void>((done) => app.listen(0, "127.0.0.1", done));
      const at = `http://127.0.0.1:${(app.address() as AddressInfo).port}/`;
      const server = spawn(command, args, { cwd: dir, stdio: ["pipe", "pipe", "ignore"] });
      try {
        const ask = asker(server);
        await ask("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } });
        const { tools } = (await ask("tools/list", {})) as { tools: { name: string }[] };
        const names = tools.map((tool) => `mcp__app__${tool.name}`);
        assert.deepEqual(
          BROWSER_TOOLS.filter((name) => !names.includes(name)),
          [],
          "this Playwright has every tool a walker is given"
        );
        const open = async (url: string): Promise<string> => JSON.stringify(await ask("tools/call", { name: "browser_navigate", arguments: { url } }));
        assert.match(await open("http://localhost:3999/"), /ERR_BLOCKED_BY_CLIENT/);
        assert.match(await open("file:///etc/hosts"), /"isError":true/);
        let page = "";
        for (let i = 0; i < 20 && !page.includes("Basket"); i++) {
          await open(at);
          page = JSON.stringify(await ask("tools/call", { name: "browser_snapshot", arguments: {} }));
        }
        assert.match(page, /Basket[\s\S]*The total is 10\.01/);
      } finally {
        server.kill();
        app.close();
      }
    }
  );
});

// Speaks to an MCP server on stdio: one question, one answer.
function asker(server: ChildProcess): (method: string, params: unknown) => Promise<unknown> {
  const waiting = new Map<number, (result: unknown) => void>();
  let heard = "";
  server.stdout?.on("data", (chunk: Buffer) => {
    heard += String(chunk);
    const lines = heard.split("\n");
    heard = lines.pop() ?? "";
    for (const line of lines.filter(Boolean)) {
      const { id, result } = JSON.parse(line) as { id?: number; result?: unknown };
      if (id !== undefined) waiting.get(id)?.(result);
    }
  });
  let last = 0;
  return (method, params) =>
    new Promise((done) => {
      waiting.set(++last, done);
      server.stdin?.write(`${JSON.stringify({ jsonrpc: "2.0", id: last, method, params })}\n`);
    });
}
