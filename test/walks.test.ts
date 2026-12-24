// Walks (lib/walks.ts, a6g walk) and the walker, who has only the app (lib/walker.ts).
import { a6g, baseTeam, bash, commit, git, holds, makeRepo, tmp, tool, write } from "./helpers.ts";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { userInfo } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { appBehind, noteAppBuild } from "../lib/app-build.ts";
import { browserProblem } from "../lib/browser.ts";
import { journeyProofFor } from "../lib/commands/e2e.ts";
import { unwalkedIn } from "../lib/commands/walks.ts";
import { loadTeam } from "../lib/config.ts";
import { compile } from "../lib/prompts.ts";
import { resolveApp } from "../lib/ready.ts";
import { writePreview } from "../lib/release/previews.ts";
import { newTask, type Task } from "../lib/tasks/model.ts";
import { openTeamStore } from "../lib/tasks/ops.ts";
import { dayOf } from "../lib/tasks/spend.ts";
import {
  createWalk,
  findingsOf,
  type How,
  isClean,
  nextWalk,
  ofTheApp,
  statesSeen,
  UNCLEAN_MOST,
  parseSteps,
  readWalks,
  saveWalk,
  unseenStates,
  type Walk,
  walked,
  walkShare,
} from "../lib/walks.ts";

// The tests' HOME is a temporary folder; the browser is in the person's own Playwright cache, if it's there at all.
process.env.PLAYWRIGHT_BROWSERS_PATH ??= join(userInfo().homedir, "Library", "Caches", "ms-playwright");
const noBrowser = browserProblem();

const at = (minute: number): string => new Date(Date.parse("2026-12-01T12:00:00.000Z") + minute * 60_000).toISOString();
const task = (fields: Partial<Task> & { id: string }): Task => ({
  ...newTask({ team: "fixture", title: `task ${fields.id}`, kind: "feature", status: "approved", by: "planner", ...fields }),
  version: 1,
  ...fields,
});
const seen = (how: How, minute: number, status = 200) => ({ path: "/", how, status, said: "", shot: "", at: at(minute) });
const walk = (n: number, fields: Partial<Walk> = {}): Walk => ({
  id: `w${n}`,
  journey: "1",
  persona: `person ${n}`,
  goal: "pay",
  device: n % 2 ? "phone" : "desktop",
  commit: "c2",
  by: "walker",
  startedAt: at(n * 10),
  looks: [seen("normal", n * 10 + 1)],
  compared: [],
  endedAt: at(n * 10 + 5),
  steps: [],
  findings: [],
  ...fields,
});
const journey = task({ id: "1", kind: "journey" });
// Commits named c1, c2 …: a later one holds the earlier.
const holdsCommit = (a: string, b: string): boolean => Number(a.slice(1)) <= Number(b.slice(1));
const stands = (walks: Walk[], tasks: Task[] = []) => walked(journey, [journey, ...tasks], walks, holdsCommit);

describe("when a journey has been walked enough", () => {
  test("two clean walks in a row, by different people or on different devices", () => {
    assert.match(stands([]).missing ?? "", /hasn't been walked/);
    assert.match(stands([walk(1)]).missing ?? "", /1 clean walk \(w1\) of the 2 in a row/);
    assert.equal(stands([walk(1), walk(2)]).missing, null);
    assert.equal(stands([walk(1, { persona: "Ana" }), walk(2, { persona: "Ana" })]).missing, null, "the same person on the other device");
    assert.match(stands([walk(1, { persona: "Ana" }), walk(3, { persona: "ana " })]).missing ?? "", /as another person, or on the other device/);
    // Minor findings don't count against it; one still under way counts for nothing.
    assert.equal(stands([walk(1), walk(2, { findings: [{ id: "9", severity: "minor" }] })]).missing, null);
    const { endedAt: _, ...open } = walk(3);
    assert.equal(stands([walk(1), walk(2), open]).missing, null);
    assert.match(stands([walk(1), { ...open, id: "w2" }]).missing ?? "", /1 clean walk/);
  });

  test("a walk that saw only errors shows nothing of the app, however clean", () => {
    const blind = { looks: [seen("normal", 21, 404), seen("slow", 22), seen("normal", 23, 0)] };
    assert.match(stands([walk(1), walk(2, blind)]).missing ?? "", /last walk \(w2\) saw no page of the app, only errors/);
    assert.match(stands([walk(1), walk(2, { looks: [] })]).missing ?? "", /saw no page/);
    assert.equal(stands([walk(1), walk(2, blind), walk(3), walk(4)]).missing, null);
  });

  test("a major finding, the walk's own or anyone's under the journey since, starts the count again", () => {
    const major = { findings: [{ id: "9", severity: "major" as const }] };
    assert.match(stands([walk(1), walk(2, major)]).missing ?? "", /last walk \(w2\) found something major/);
    assert.match(stands([walk(1), walk(2, major), walk(3)]).missing ?? "", /1 clean walk \(w3\)/);
    assert.equal(stands([walk(1), walk(2, major), walk(3), walk(4)]).missing, null);
    const bug = (fields: Partial<Task>) => task({ id: "7", kind: "bug", severity: "major", parent: "1", createdAt: at(60), ...fields });
    assert.match(stands([walk(1), walk(2)], [bug({})]).missing ?? "", /a major finding \(#7\) since its last walk \(w2\)/);
    assert.match(stands([walk(1), walk(2)], [bug({ status: "done" })]).missing ?? "", /major finding/, "fixed since, it's walked again");
    for (const other of [bug({ severity: "minor" }), bug({ parent: "2" }), bug({ createdAt: at(1) }), bug({ kind: "test" })])
      assert.equal(stands([walk(1), walk(2)], [other]).missing, null);
    // Judged major after the walk, or minor since: the worse of the two counts.
    const minor = { findings: [{ id: "7", severity: "minor" as const }] };
    const judged = (severity: "major" | "minor") => [bug({ severity, parent: null, createdAt: at(22) })];
    assert.equal(stands([walk(1), walk(2, minor)], judged("minor")).missing, null);
    assert.match(stands([walk(1), walk(2, minor)], judged("major")).missing ?? "", /last walk \(w2\) found something major/);
    assert.match(stands([walk(1), walk(2, { findings: [{ id: "7", severity: "major" }] })], judged("minor")).missing ?? "", /found something major/);
  });

  test("one on a preview counts once what it walked is merged", () => {
    const merged = (a: string, b: string): boolean => (b === "HEAD" ? a !== "c9" : holdsCommit(a, b));
    const now = (walks: Walk[]) => walked(journey, [journey], walks, merged);
    const on = (n: number, commit: string) => walk(n, { commit, preview: { name: "b2-x", url: "https://x.example.dev" } });
    assert.match(now([on(1, "c9"), on(2, "c9")]).missing ?? "", /only been walked on a preview of a branch that isn't merged/);
    assert.match(now([walk(1), on(2, "c9")]).missing ?? "", /1 clean walk \(w1\)/);
    assert.equal(now([on(1, "c1"), on(2, "c2")]).missing, null);
    // Nor does what one of them found hold the journey back, or start the count again.
    assert.equal(now([walk(1), walk(2), on(3, "c9")]).missing, null);
    assert.deepEqual([nextWalk(journey, [journey], [on(1, "c9")], merged)?.done, ofTheApp([on(1, "c9"), walk(2)], merged).length], [0, 1]);
  });

  test("what merged last under it has been walked", () => {
    const done = (sha: string, by = "merge-queue") =>
      task({
        id: "5",
        parent: "1",
        status: "done",
        sha,
        history: [{ at: at(1), by, what: "", from: "review", to: "done", ...(by === "planner" ? {} : { sha }) }],
      });
    assert.equal(stands([walk(1), walk(2)], [done("c3", "planner")]).missing, null, "folded into another, its own commit merged nowhere");
    assert.equal(stands([walk(1), walk(2)], [done("c2")]).missing, null);
    assert.match(stands([walk(1), walk(2)], [done("c3")]).missing ?? "", /#5 merged, and nobody has walked it since/);
    assert.equal(stands([walk(1), walk(2, { commit: "c3" })], [done("c3")]).missing, null, "the newest walk holds it");
  });

  test("the next walk is on the device the last clean one wasn't, and there's none once it's walked enough", () => {
    const next = (walks: Walk[], tasks: Task[] = []) => nextWalk(journey, [journey, ...tasks], walks, holdsCommit);
    assert.deepEqual([next([])?.device, next([])?.done], ["phone", 0]);
    assert.deepEqual([next([walk(1)])?.device, next([walk(1)])?.done, next([walk(1)])?.since], ["desktop", 1, at(15)]);
    assert.equal(next([walk(1, { device: "desktop" })])?.device, "phone");
    // Begun and never recorded, a walk counts for nothing.
    assert.equal(next([walk(1), walk(2, { endedAt: undefined as never })])?.done, 1);
    assert.equal(next([walk(1), walk(2)]), null);
  });

  test("none starts while what the last one found is open, and after so many in a row it's the planner's to say why", () => {
    const next = (walks: Walk[], tasks: Task[] = []) => nextWalk(journey, [journey, ...tasks], walks, holdsCommit);
    const found = { findings: [{ id: "7", severity: "major" as const }] };
    const bug = (status: Task["status"]) => [task({ id: "7", kind: "bug", severity: "major", status, createdAt: at(22) })];
    for (const status of ["triage", "approved", "building", "review", "question"] as const)
      assert.equal(next([walk(1), walk(2, found)], bug(status)), null, status);
    for (const status of ["done", "rejected"] as const) assert.equal(next([walk(1), walk(2, found)], bug(status))?.over, null, status);
    const many = (n: number): Walk[] => [walk(1), ...[...Array(n)].map((_, i) => walk(i + 2, found))];
    assert.equal(next(many(UNCLEAN_MOST - 1), bug("done"))?.over, null);
    assert.match(next(many(UNCLEAN_MOST), bug("done"))?.over ?? "", /its last 5 walks each found something major/);
    assert.equal(next([...many(UNCLEAN_MOST), walk(20)], bug("done"))?.over, null, "a clean one starts the count again");
  });

  test("the states it was seen in come from what the factory photographed", () => {
    assert.deepEqual(unseenStates("1", [walk(1)]), ["empty", "slow", "offline", "error"]);
    const [first, second] = [
      walk(1, { looks: [seen("normal", 11), seen("slow", 12)], empty: "says how to start" }),
      walk(2, { looks: [seen("error", 21)] }),
    ];
    assert.deepEqual(unseenStates("1", [first, second]), ["offline"]);
    assert.deepEqual(statesSeen("1", [first, second]), { empty: at(15), slow: at(12), offline: null, error: at(21) }, "each by its own look");
    const wrong = walk(3, { looks: [seen("slow", 31, 404), seen("offline", 32, 500), seen("error", 33, 0)], empty: "nothing" });
    assert.deepEqual(unseenStates("1", [wrong]), ["empty", "slow", "offline", "error"], "a page that isn't there shows no state of the app");
  });

  test("a walk's findings are those it names and all its walker filed meanwhile, whatever they're under", () => {
    const mine = walk(1, { startedAt: at(10) });
    const tasks = [
      task({ id: "20", kind: "ux", severity: "minor", by: "walker", parent: "1", createdAt: at(11) }),
      task({ id: "21", kind: "bug", severity: "major", by: "walker", parent: "1", createdAt: at(12) }),
      task({ id: "22", kind: "bug", severity: "major", by: "walker", parent: "1", createdAt: at(1) }),
      task({ id: "23", kind: "bug", severity: "blocker", by: "tester", parent: "1", createdAt: at(12) }),
    ];
    assert.deepEqual(
      findingsOf(mine, [], tasks).map((f) => f.id),
      ["20", "21"]
    );
    assert.deepEqual(
      findingsOf(mine, ["23"], tasks).map((f) => f.id),
      ["20", "21", "23"]
    );
    assert.equal(isClean({ ...mine, findings: findingsOf(mine, [], tasks) }, tasks), false);
    const loose = [
      task({ id: "30", kind: "bug", severity: "blocker", by: "walker", parent: null, createdAt: at(12) }),
      task({ id: "31", kind: "bug", severity: "blocker", by: "walker", parent: "2", createdAt: at(12) }),
    ];
    assert.deepEqual(findingsOf(mine, [], loose), [
      { id: "30", severity: "blocker" },
      { id: "31", severity: "blocker" },
    ]);
    // Another journey being walked at the same time has its own walker, by the same name.
    const other = walk(5, { journey: "2", startedAt: at(9), endedAt: at(14) });
    assert.deepEqual(
      findingsOf(mine, [], loose, [mine, other]).map((f) => f.id),
      ["30"]
    );
    assert.equal(findingsOf(mine, [], loose, [mine, walk(6, { journey: "2", startedAt: at(1), endedAt: at(5) })]).length, 2, "over before this one began");
  });

  test("steps say what was done and what was seen", () => {
    assert.deepEqual(parseSteps("# my walk\n- opened / -> a list\n2. pressed Pay → nothing\n\nwent back -> the list again\n")[1], {
      did: "pressed Pay",
      saw: "nothing",
    });
    assert.throws(() => parseSteps("a -> b\nc -> d"), /at least 3 steps/);
    assert.throws(() => parseSteps("a -> b\nlooked fine\nc -> d"), /what you did and what you saw.*looked fine/);
  });

  test("walks take at most their share of the spend", () => {
    const row = (role: string, cost: number, unpriced = 0) => ({
      role,
      model: "opus",
      cost,
      requests: 1,
      unpriced,
      task: null,
      reason: null,
      sessions: [role],
    });
    const unknown = walkShare([{ day: "2026-12-01", machine: "m", rows: [row("walker", 0, 1), row("builder", 90)] }] as never, 10);
    assert.deepEqual(unknown, { percent: 0, most: 10, over: true, unpriced: true }, "what a model with no price costs can't be held to a share");
    assert.equal(walkShare([{ day: "2026-12-01", machine: "m", rows: [row("walker", 1), row("builder", 90, 1)] }] as never, 10).over, false);
    const days = (walker: number, builder: number) =>
      [{ day: "2026-12-01", machine: "m", rows: [row("walker", walker), row("builder", builder)] }] as never;
    assert.deepEqual(walkShare(days(9, 91), 10), { percent: 9, most: 10, over: false, unpriced: false });
    assert.equal(walkShare(days(10, 90), 10).over, true);
    assert.equal(walkShare(days(0, 0), 10).over, false, "nothing spent yet: the first walk starts");
  });

  test("app.json turns them on, with a share, and registers what a walker may read", () => {
    const app = (raw: Record<string, unknown>) => resolveApp({ kind: "web-app", level: "launch", ...raw });
    assert.equal(app({}).app.walks, null);
    assert.deepEqual(app({ walks: {} }).app.walks, { share: 10 });
    assert.deepEqual(app({ walks: { share: 25 }, data: { orders: { run: "cat o", says: "orders" } } }).problems, []);
    assert.match(app({ walks: { share: 0 } }).problems.join(), /walks\.share/);
    assert.match(app({ walks: true }).problems.join(), /walks: an object/);
    assert.match(app({ walks: { shares: 1 } }).problems.join(), /shares/);
    assert.match(app({ data: { orders: { run: "x", says: "y" } } }).problems.join(), /walks are off/);
    assert.match(app({ walks: {}, data: { orders: { run: "x" } } }).problems.join(), /data\.orders\.says/);
    assert.match(resolveApp({ kind: "api", level: "launch", walks: {} }).problems.join(), /no pages to walk/);
  });
});

const ROLES = { planner: {}, builder: { limit: 2 }, reviewer: { limit: 1 }, walker: {} };

describe("the walker has only the app (the guard)", () => {
  const home = makeRepo(baseTeam({ roles: ROLES }), {
    "e2e/pay.spec.ts": "test('pays', () => {})\n",
    "docs/spec.md": "it pays\n",
    "public/logo.png": "x",
    "1": "a file with a number's name\n",
  });
  const notes = join(home, ".a6g", "run", "scratch");
  write(home, { ".a6g/run/scratch/steps.md": "a -> b\n", ".a6g/run/shots/walks/w1/1-normal.png": "x", ".a6g/run/state/walks/w1.json": "{}" });
  const read = (path: string, expected: "allow" | "refuse", role = "walker", options = {}) =>
    tool(home, role, "Read", { file_path: join(home, path) }, expected, options);

  test("it reads its notes and the pictures, and no file of the repository, by any tool", async () => {
    await holds([
      read(".a6g/run/scratch/steps.md", "allow"),
      read(".a6g/run/shots/walks/w1/1-normal.png", "allow"),
      ...["public/logo.png", "src/app.ts", "README.md", "e2e/pay.spec.ts", "docs/spec.md", ".a6g/team.json", ".a6g/run/state/walks/w1.json"].map((path) =>
        read(path, "refuse")
      ),
      read(".a6g/run/scratch/../../../src/app.ts", "refuse"),
      tool(home, "walker", "Grep", { pattern: "pays" }, "refuse"),
      tool(home, "walker", "Grep", { pattern: "pays", path: home }, "refuse"),
      tool(home, "walker", "Grep", { pattern: "a", path: notes }, "allow"),
      tool(home, "walker", "WebFetch", { url: "http://localhost:3000/", prompt: "x" }, "refuse"),
      tool(home, "walker", "mcp__t3-code__preview_open", {}, "allow"),
      tool(home, "walker", "mcp__t3-code__preview_navigate", { url: `file://${home}/src/app.ts` }, "refuse"),
      tool(home, "walker", "mcp__t3-code__preview_navigate", { url: "view-source:http://localhost:3000/" }, "refuse"),
      // A browser drops these characters from an address.
      tool(home, "walker", "mcp__t3-code__preview_open", { url: `fi\tle://${home}/src/app.ts` }, "refuse"),
      tool(home, "walker", "mcp__t3-code__preview_open", { url: `file\n://${home}/src/app.ts` }, "refuse"),
      tool(home, "walker", "mcp__t3-code__preview_navigate", { url: "http://localhost:3000/profile" }, "allow"),
      tool(home, "walker", "LSP", { operation: "hover", filePath: join(home, "src/app.ts"), line: 1, character: 1 }, "refuse"),
      tool(home, "reviewer", "LSP", { operation: "hover", filePath: join(home, "src/app.ts"), line: 1, character: 1 }, "allow"),
      // The rest of the team reads as ever.
      read("src/app.ts", "allow", "reviewer"),
      // Its subagents have its role's name in their session, so they're held to the same.
      read("src/app.ts", "refuse", "Explore", { env: { A6G_ROLE: "walker" } }),
      bash(home, "Explore", "cat src/app.ts", "refuse", { env: { A6G_ROLE: "walker" } }),
    ]);
  });

  test("its shell runs the walk's commands and plain work on its notes, nothing that reaches the code", async () => {
    const yes = [
      'a6g walk start 1 --persona "Ana, new here" --goal "pay a bill" --device phone',
      "a6g walk look w1 /bills --how slow",
      "a6g walk look w1 /bills | head -n 20",
      "a6g walk record w1 --steps .a6g/run/scratch/steps.md",
      "a6g walk status",
      "a6g task list --all | grep -i pay",
      'a6g task add "Paying says nothing" --kind ux --sev major --parent 1 --body-file .a6g/run/scratch/steps.md',
      "a6g ready",
      "cat .a6g/run/scratch/steps.md | head -20",
      "cat > .a6g/run/scratch/more.md <<'EOF'\nopened src/app.ts -> x\nEOF",
      "cd .a6g/run/scratch && cat steps.md",
      "ls .a6g/run/scratch",
      "date",
      "head -n 5 .a6g/run/scratch/steps.md",
      "tail -5 .a6g/run/scratch/steps.md",
      "grep -c 'a.*b' .a6g/run/scratch/steps.md",
      "grep -A 2 -m 1 a .a6g/run/scratch/steps.md",
      "jq '.[0]' .a6g/run/scratch/steps.md",
      "sort -k 2 .a6g/run/scratch/steps.md | uniq -c",
    ];
    const no = [
      "cat src/app.ts",
      "cat .a6g/run/scratch/steps.md src/app.ts",
      "cat < src/app.ts",
      'echo "$(cat src/app.ts)"',
      'echo "$(<src/app.ts)"',
      "head -n 20 README.md",
      "grep -rn pays .",
      "grep -epays e2e/pay.spec.ts",
      "grep -r pays",
      "ls",
      "ls src",
      "cp src/app.ts .a6g/run/scratch/x",
      "cd src && cat app.ts",
      "sed -n 1,20p src/app.ts",
      "rg pays",
      "git show HEAD:src/app.ts",
      "git log -p",
      "node -e \"console.log(require('fs').readFileSync('src/app.ts','utf8'))\"",
      "python3 -c \"print(open('src/app.ts').read())\"",
      "bash -c 'cat src/app.ts'",
      "xargs cat",
      "env cat src/app.ts",
      "curl http://localhost:3000/",
      "a6g blast HEAD",
      "a6g lock app -- cat src/app.ts",
      "a6g gate",
      "a6g walk record w1 --steps src/app.ts",
      'a6g task add "x" --body-file src/app.ts',
      "a6g task approve 1",
      "a6g ready --file",
      "ln -s ../../../src .a6g/run/scratch/src",
      // What the shell makes of a word: a wildcard, a brace, another way to write a character.
      "cat *",
      "cd src && cat *",
      "tail -n 5 *",
      "head -c 9999 *",
      "cat src/ap?.ts",
      "cat src/[a]pp.ts",
      "cat {src/app,README}.*",
      "cat src/{app,x}.ts",
      "cat $'src\\x2fapp.ts'",
      "cat $HOME/x",
      "cp * .a6g/run/scratch/",
      // A short word or a number is a file's name too.
      "cat 1",
      "head -n 3 1",
      "cd src && cat app.ts",
      // The pattern is only the first word, and only when no option gives it.
      "grep e src/app.ts",
      "grep -h e src/app.ts",
      "grep -e x src/app.ts",
      "grep -m 1 e src/app.ts",
      "grep -f src/app.ts .a6g/run/scratch/steps.md",
      "grep --file=src/app.ts .a6g/run/scratch/steps.md",
      "jq . src/app.ts",
      "jq -f src/app.ts .a6g/run/scratch/steps.md",
      "cat -- src/app.ts",
    ];
    await holds([...yes.map((c) => bash(home, "walker", c, "allow")), ...no.map((c) => bash(home, "walker", c, "refuse"))]);
  });

  test("only a walker makes a walk, and nobody writes its record", async () => {
    await holds([
      ...["planner", "builder", "reviewer"].map((role) => bash(home, role, "a6g walk start 1 --persona a --goal b --device phone", "refuse")),
      bash(home, "planner", "a6g walk record w1 --steps x", "refuse"),
      bash(home, "planner", "a6g walk status", "allow"),
      ...["planner", "builder", "walker"].map((role) =>
        tool(home, role, "Write", { file_path: join(home, ".a6g/run/state/walks/w2.json"), content: "{}" }, "refuse")
      ),
      bash(home, "walker", "echo '{}' > .a6g/run/state/walks/w2.json", "refuse"),
      bash(home, "walker", "cp .a6g/run/scratch/steps.md .a6g/run/state/walks/w2.json", "refuse"),
      tool(home, "walker", "Write", { file_path: join(home, "src/app.ts"), content: "" }, "refuse"),
      tool(home, "walker", "Write", { file_path: join(notes, "steps.md"), content: "a -> b" }, "allow"),
    ]);
  });
});

describe("the rules each role gets", () => {
  const app = { kind: "web-app", level: "launch", walks: { share: 20 } };
  test("a walker's name the walk's commands and none of the documents; the planner's say when to start one", () => {
    const home = makeRepo(baseTeam({ board: "tasks", docs: ["docs/spec.md"], roles: ROLES }), {
      "docs/spec.md": "it pays\n",
      ".a6g/lessons.md": "- the build needs node 24\n",
      ".a6g/app.json": app,
    });
    const team = loadTeam(home);
    const walker = compile(team, "walker");
    assert.match(walker, /a6g walk start/);
    assert.doesNotMatch(walker, /docs\/spec\.md|node 24|a6g gate/);
    assert.match(compile(team, "planner"), /## Walks[\s\S]*20% of what the team spends/);
    assert.doesNotMatch(compile(team, "builder"), /## Walks/);
  });
  test("a team without a walker reads as it did, and one whose walks are off is told to start none", () => {
    const home = makeRepo(baseTeam({ board: "tasks" }));
    assert.doesNotMatch(compile(loadTeam(home), "planner"), /walk/i);
    assert.match(compile(loadTeam(makeRepo(baseTeam({ board: "tasks", roles: ROLES }))), "planner"), /walks are off/);
  });
});

// A shop with a list that needs its own request, and nothing said when it fails.
const PAGE = `<!doctype html><html lang="en"><meta name="viewport" content="width=device-width"><title>Orders</title><body><h1>Orders</h1><p id="o">Loading</p>
<script>fetch("/api/orders").then((r) => r.ok ? r.json() : Promise.reject()).then((o) => { document.getElementById("o").textContent = o.length + " orders"; }).catch(() => { document.getElementById("o").textContent = "Something went wrong"; });</script></body></html>`;

describe("a6g walk on a running app", { timeout: 180_000 }, () => {
  let server: Server;
  let url = "";
  before(async () => {
    server = createServer((request, response) => {
      // Another program of this machine, by the other name of this server.
      if (request.headers.host?.startsWith("127.0.0.1") === false) return void response.end("this machine's own");
      if (request.url === "/on") return void response.writeHead(302, { location: `${url.replace("127.0.0.1", "localhost")}/` }).end();
      const api = request.url === "/api/orders";
      response.writeHead(request.url === "/gone" ? 404 : 200, { "content-type": api ? "application/json" : "text/html" });
      response.end(api ? "[1,2]" : PAGE);
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  });
  after(() => server.close());

  const app = { kind: "web-app", level: "preview", walks: {}, data: { orders: { run: "cat data/orders.json; echo", says: "every order" } } };
  const teamWith = (files: Record<string, unknown>) => {
    const home = makeRepo(baseTeam({ board: "tasks", tasks: { store: "files" }, roles: ROLES, pages: { appUrl: url } }), {
      "data/orders.json": "[1, 2]",
      ...files,
    });
    const run = tmp("a6g-run-");
    const as = (role: string) => ({ cwd: home, env: { A6G_HOME_DIR: home, A6G_TEAM: "fixture", A6G_ROLE: role, A6G_RUN: run } });
    return { home, run, as };
  };
  const start = ["walk", "start", "1", "--persona", "Ana, new here", "--goal", "see what I ordered", "--device"];

  test("off without app.json's walks, and only a walker's on a team", async () => {
    const { as } = teamWith({});
    await a6g(["task", "add", "See my orders", "--kind", "journey"], as("planner"));
    const off = await a6g([...start, "phone"], as("walker"));
    assert.deepEqual([off.code, /walks are off/.test(off.out)], [2, true], off.out);
    const theirs = await a6g([...start, "phone"], as("builder"));
    assert.deepEqual([theirs.code, /only a walker/.test(theirs.out)], [2, true], theirs.out);
  });

  test("one on a preview is at the commit that's up there, and only while it is", async () => {
    const { home, as } = teamWith({ ".a6g/app.json": app });
    await a6g(["task", "add", "See my orders", "--kind", "journey"], as("planner"));
    const sha = "a".repeat(40);
    const preview = { name: "one-abcde", branch: "a6g/b1-x", task: null, cycle: null, sha, url, at: new Date().toISOString(), rules: sha };
    const walks = async (state: "failed" | "up") => {
      writePreview(home, loadTeam(home), { ...preview, state });
      return a6g([...start, "phone", "--preview", preview.name], as("walker"));
    };
    assert.match((await walks("failed")).out, /no preview "one-abcde" is up: a6g release shows what is/);
    const { code, out } = await walks("up");
    assert.deepEqual([code, /walk w1: at aaaaaaaaa, on a phone/.test(out)], [0, true], out);
  });

  test("a journey closes after two clean walks, each recorded with what the factory saw", { skip: noBrowser ?? false }, async () => {
    const { home, run, as } = teamWith({ ".a6g/app.json": app });
    const walker = as("walker");
    await a6g(["task", "add", "See my orders", "--kind", "journey"], as("planner"));
    const store = await openTeamStore(loadTeam(home), run, home);
    const tasks = () => store.tasks.all();
    const proof = async () => journeyProofFor(home, loadTeam(home))((await tasks()).find((t) => t.id === "1") as Task, await tasks());
    assert.match((await proof()) ?? "", /journey 1 hasn't been walked/);

    const first = await a6g([...start, "phone"], walker);
    assert.equal(first.code, 0, first.out);
    assert.match(first.out, /walk w1: at .{9}, on a phone[\s\S]*You are Ana[\s\S]*empty, slow, offline, error[\s\S]*orders \(every order\)/);
    // Nothing is recorded before the app was looked at.
    write(home, { ".a6g/run/scratch/steps.md": "opened / -> Orders\nread the list -> 2 orders\nwent back -> the same\n" });
    const steps = ["--steps", ".a6g/run/scratch/steps.md"];
    assert.match((await a6g(["walk", "record", "w1", ...steps], walker)).out, /look at the app first/);
    assert.equal((await a6g(["walk", "look", "w1", "/gone"], walker)).code, 0);
    assert.match((await a6g(["walk", "record", "w1", ...steps], walker)).out, /every look so far was of an error \(\/gone 404\)/);
    // Another host's address that starts like a path is none of the app's.
    for (const [path, at] of [
      ["/\\localhost:9/x", "http://localhost:9"],
      ["/\t/metadata.internal/", "http://metadata.internal"],
    ] as const) {
      const { code, out } = await a6g(["walk", "look", "w1", path], walker);
      assert.deepEqual([code, out.includes(`isn't a page of the app: it leads to ${at}`)], [2, true], out);
    }
    // Nor does a page of the app's that sends the browser on show a member in a container what's there.
    for (const how of ["normal", "slow", "error"]) {
      const { code, out } = await a6g(["walk", "look", "w1", "/on", "--how", how], { ...walker, env: { ...walker.env, A6G_BOX: "x" } });
      assert.deepEqual([code, /led to http:\/\/localhost:\d+, which isn't the team's app/.test(out), /machine's own/.test(out)], [2, true, false], out);
    }
    const looks = await Promise.all(["normal", "slow", "offline", "error"].map((how) => a6g(["walk", "look", "w1", "/", "--how", how], walker)));
    for (const look of looks) assert.equal(look.code, 0, look.out);
    assert.match(looks[0]?.out ?? "", /HTTP 200[\s\S]*2 orders/);
    assert.match(looks[1]?.out ?? "", /took \d+\.\d s to load/);
    assert.match(looks[2]?.out ?? "", /browser's own error page/);
    assert.match(looks[3]?.out ?? "", /1 of the page's own requests[\s\S]*Something went wrong/);
    const data = await a6g(["walk", "data", "w1", "orders"], walker);
    assert.match(data.out, /\[1, 2\]/);
    assert.match((await a6g(["walk", "data", "w1", "people"], walker)).out, /registered orders, not people/);
    const recorded = await a6g(["walk", "record", "w1", ...steps, "--empty", "a blank page"], walker);
    assert.match(recorded.out, /walk w1: clean[\s\S]*1 clean walk \(w1\) of the 2/);
    const [w1] = readWalks(home);
    assert.deepEqual([w1?.looks.length, w1?.commit, w1?.by, w1?.compared[0]?.name], [5, git(home, "rev-parse", "HEAD"), "walker", "orders"]);
    for (const look of w1?.looks ?? []) assert.ok(existsSync(join(home, look.shot)), look.shot);
    assert.match((await a6g(["walk", "record", "w1", ...steps], walker)).out, /recorded already/);

    // The second finds something major, so the count starts again.
    await a6g([...start, "desktop"], walker);
    await a6g(["walk", "look", "w2", "/"], walker);
    const body = "I opened Orders to see what I bought, and it only says how many there are.";
    await a6g(["task", "add", "It doesn't say what I ordered", "--kind", "ux", "--sev", "major", "--parent", "1", "--body", body], walker);
    assert.match((await a6g(["walk", "record", "w2", ...steps], walker)).out, /not clean: #2 \(major\)/);
    assert.match((await proof()) ?? "", /last walk \(w2\) found something major/);
    for (const device of ["phone", "desktop"]) {
      const started = await a6g([...start, device], walker);
      const id = /walk (w\d+)/.exec(started.out)?.[1] as string;
      await a6g(["walk", "look", id, "/"], walker);
      assert.match((await a6g(["walk", "record", id, ...steps], walker)).out, /clean/);
    }
    assert.equal(await proof(), null);
    const status = await a6g(["walk", "status"], as("planner"));
    assert.match(status.out, /0% of the team's spend[\s\S]*journey 1[\s\S]*walked: w4 and w3 were clean/);
    // The checklist reads the same records: walked, but not empty again since, which any walk's word covers.
    const ready = await a6g(["ready", "--json", "--level", "launch"], as("planner"));
    const lines = (JSON.parse(ready.out) as { lines: { id: string; state: string }[] }).lines;
    assert.deepEqual(
      ["walked", "states"].map((id) => lines.find((l) => l.id === id)?.state),
      ["proven", "proven"],
      ready.out
    );

    // Past their share, none start.
    await store.usage.publish([
      {
        day: dayOf(new Date()),
        machine: "m",
        rows: [
          ["walker", 2],
          ["builder", 8],
        ].map(([role, cost]) => ({ role, model: "opus", cost, requests: 1, unpriced: 0 })),
      },
    ] as never);
    const over = await a6g([...start, "phone"], walker);
    assert.deepEqual([over.code, /walks have taken 20% of what the team spent in 30 days, and 10% is all they may/.test(over.out)], [2, true], over.out);
    await store.close();
  });

  test("a checklist that can't be read closes no journey: whether it asks for walks isn't known", async () => {
    const { home, as, run } = teamWith({ ".a6g/app.json": app });
    await a6g(["task", "add", "See my orders", "--kind", "journey"], as("planner"));
    const store = await openTeamStore(loadTeam(home), run, home);
    const all = await store.tasks.all();
    const proof = () => journeyProofFor(home, loadTeam(home))(all[0] as Task, all);
    assert.match(proof() ?? "", /hasn't been walked/);
    for (const broken of ["{ not json", { kind: "web-app", level: "preview", walks: { shares: 1 } }]) {
      write(home, { ".a6g/app.json": broken });
      let said: string | null = null;
      try {
        said = proof();
      } catch (error) {
        said = (error as Error).message;
      }
      assert.match(said ?? "", /app\.json/, JSON.stringify(broken));
    }
    await store.close();
  });

  test("a team that turned nothing on closes journeys as it did", async () => {
    const { home, as, run } = teamWith({});
    await a6g(["task", "add", "See my orders", "--kind", "journey"], as("planner"));
    const store = await openTeamStore(loadTeam(home), run, home);
    const all = await store.tasks.all();
    assert.equal(journeyProofFor(home, loadTeam(home))(all[0] as Task, all), null);
    await store.close();
  });

  test("code hears of a journey that needs a walk once its work is done, with walks on and a walker to make them", async () => {
    const needs = async (files: Record<string, unknown>, change: (t: Task) => Task = (t) => t, usage: [string, number][] = []) => {
      const { home, run } = teamWith(files);
      const store = await openTeamStore(loadTeam(home), run, home);
      const all = [journey, task({ id: "2", parent: "1", status: "done" })].map(change);
      if (usage.length)
        await store.usage.publish([
          { day: dayOf(new Date()), machine: "m", rows: usage.map(([role, cost]) => ({ role, model: "opus", cost, requests: 1, unpriced: 0 })) },
        ] as never);
      const found = await unwalkedIn(home, loadTeam(home), store, all);
      await store.close();
      return found;
    };
    const on = { ".a6g/app.json": app };
    const [found] = await needs(on);
    assert.deepEqual([found?.journey, found?.done, found?.device, found?.over], ["1", 0, "phone", null]);
    assert.deepEqual(await needs({}), [], "no checklist");
    assert.deepEqual(await needs({ ".a6g/app.json": { ...app, walks: undefined } }), [], "walks are off");
    assert.deepEqual(await needs(on, (t) => (t.id === "2" ? { ...t, status: "building" } : t)), [], "its work isn't done");
    const [over] = await needs(on, undefined, [
      ["walker", 2],
      ["builder", 8],
    ]);
    assert.match(over?.over ?? "", /walks have taken 20%/);
    // Its tests come first, where the team's journeys need them.
    const strict = makeRepo(baseTeam({ board: "tasks", tasks: { store: "files" }, roles: ROLES, harness: { journeys: "required" } }), on);
    const store = await openTeamStore(loadTeam(strict), tmp("a6g-run-"), strict);
    assert.deepEqual(await unwalkedIn(strict, loadTeam(strict), store, [journey, task({ id: "2", parent: "1", status: "done" })]), []);
    await store.close();
  });

  test("a walk is of the app as it was last rebuilt: none starts while that's behind the branch", async () => {
    const { home, as } = teamWith({ ".a6g/app.json": app });
    const team = { afterMerge: "true" };
    assert.equal(appBehind(home, team), null, "nothing says yet");
    noteAppBuild(home, true);
    assert.equal(appBehind(home, team), null);
    commit(home, { ".a6g/lessons.md": "- one\n" });
    assert.equal(appBehind(home, team), null, "the team's notes are in no build");
    commit(home, { "src/app.ts": "export const a = 2;\n" });
    assert.match(appBehind(home, team)?.why ?? "", /last rebuilt at .{9}, and the code has changed since/);
    assert.equal(appBehind(home, team)?.waiting, true, "its merge may be rebuilding it");
    assert.equal(appBehind(home, team, Date.now() + 3 * 60 * 60_000)?.waiting, false);
    assert.equal(appBehind(home, { afterMerge: null }), null, "a team whose merges rebuild nothing");
    noteAppBuild(home, false);
    assert.match(appBehind(home, team)?.why ?? "", /last rebuild, at .{9}, failed/);
    // The command and the code that starts walkers both ask.
    const rules = JSON.parse(readFileSync(join(home, ".a6g/team.json"), "utf8")) as Record<string, unknown>;
    commit(home, { ".a6g/team.json": JSON.stringify({ ...rules, afterMerge: "true" }) });
    await a6g(["task", "add", "See my orders", "--kind", "journey"], as("planner"));
    const held = await a6g([...start, "phone"], as("walker"));
    assert.deepEqual([held.code, /last rebuild, at .{9}, failed/.test(held.out)], [2, true], held.out);
    const store = await openTeamStore(loadTeam(home), tmp("a6g-run-"), home);
    const all = [journey, task({ id: "2", parent: "1", status: "done" })];
    assert.match((await unwalkedIn(home, loadTeam(home), store, all))[0]?.over ?? "", /failed/, "the planner hears why");
    noteAppBuild(home, true);
    assert.equal((await unwalkedIn(home, loadTeam(home), store, all))[0]?.over, null);
    commit(home, { "src/app.ts": "export const a = 3;\n" });
    assert.deepEqual(await unwalkedIn(home, loadTeam(home), store, all), [], "just merged: it waits for the rebuild");
    await store.close();
  });

  test("a6g check says when walks are on and nobody can make one", async () => {
    const home = makeRepo(baseTeam(), { ".a6g/app.json": app });
    assert.match((await a6g(["check", home], { cwd: home })).out, /FAIL\s+app\.json turns walks on, and the team has no walker/);
  });
});

test("walks started at once get a number each, and a record that can't be read shows nothing", () => {
  const home = makeRepo();
  const fields = { journey: "1", persona: "a", goal: "b", device: "phone" as const, commit: commit(home, { x: "1" }), by: "walker", startedAt: at(1) };
  assert.deepEqual([createWalk(home, fields).id, createWalk(home, fields).id], ["w1", "w2"]);
  write(home, { ".a6g/run/state/walks/w3.json": "{ not json" });
  assert.equal(createWalk(home, fields).id, "w4");
  saveWalk(home, { ...(readWalks(home)[0] as Walk), endedAt: at(2) });
  assert.equal(readWalks(home).length, 3);
  assert.match(readFileSync(join(home, ".a6g/run/state/walks/w1.json"), "utf8"), /endedAt/);
});
