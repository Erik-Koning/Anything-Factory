// Whole journeys (lib/tasks/journey.ts) with the rest of the factory: the hand-offs code takes, the app checklist, and
// the settings that can't be on together. Each works alone in its own tests; these hold them to each other.
import { a6g, baseTeam, bash, commit, git, holds, makeRepo, ROOT, tmp, write } from "./helpers.ts";
import { fakeWorld } from "./fake-t3.ts";
import { read, ready, SEATS, wholeRaw } from "./journey-record.ts";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { contentsOf } from "../lib/backup.ts";
import { releaseState } from "../lib/commands/release-status.ts";
import { gather } from "../lib/commands/ready.ts";
import { agentOf, isBlind, loadTeam, normalize } from "../lib/config.ts";
import { type DispatchInput, forPlanner, next, owed } from "../lib/dispatch.ts";
import { resolveHandoffs } from "../lib/handoffs.ts";
import { compile } from "../lib/prompts.ts";
import { type App, forTeam, linesToFile, loadApp, type Standing, standings } from "../lib/ready.ts";
import { unreleased } from "../lib/release.ts";
import { writeLive } from "../lib/release/record.ts";
import type { SpecResult } from "../lib/suite.ts";
import { fileStore } from "../lib/tasks/files.ts";
import { type JourneyWhole, panelStands } from "../lib/tasks/journey.ts";
import { newTask, type Task } from "../lib/tasks/model.ts";
import { closeMerged, wholeContext } from "../lib/tasks/ops.ts";

let n = 100;
const task = (fields: Partial<Task> = {}): Task =>
  ({
    ...newTask({ team: "fixture", title: `Task ${++n}`, kind: "feature", status: "approved", by: "planner" }),
    id: String(n),
    version: 1,
    ...fields,
  }) as Task;
const NOW = Date.parse("2026-12-23T12:00:00Z");
const under = task({ id: "2", parent: "1", status: "done", sha: "b".repeat(40) });
const journey = (whole: JourneyWhole = ready()): Task => task({ id: "1", kind: "journey", title: "Give one thing", journey: whole });

describe("code taking the hand-offs, on a team whose journeys are whole", () => {
  const { map } = resolveHandoffs({ extends: "flow", mode: "on" }, null);
  const roles = ["planner", "builder", "reviewer", "ux-specialist", "tester", "walker", "architect"];
  const at = (all: Task[]): DispatchInput => ({
    map,
    roles,
    all,
    now: NOW,
    hold: null,
    starts: [],
    branches: {},
    members: [],
    running: {},
    ledger: [],
  });

  test("a finished one is its panel's, which the planner seats: code starts no audit of its own", () => {
    const plain = at([task({ id: "1", kind: "journey" }), under]);
    assert.deepEqual(
      owed(plain).map((d) => [d.event, d.by, d.role]),
      [["journey.due", "code", "ux-specialist"]],
      "any other journey is audited as the map says"
    );
    const it = at([journey(), under]);
    const dues = owed(it);
    assert.deepEqual(
      dues.map((d) => [d.event, d.by, d.role]),
      [["journey.due", "planner", null]]
    );
    assert.deepEqual(next(it, dues), [], "nobody is started");
    const off = at([journey(ready({ off: true })), under]);
    assert.equal(owed(off)[0]?.by, "code", "one from before the team turned it off is a plain journey again");
  });

  test("a quiet tick brings up what of one is the planner's, and nothing once it's done", () => {
    const all = [journey(ready({ reads: [] })), under];
    const whole = wholeContext(all, SEATS, "2026-12-23");
    assert.match(whole.join("\n"), /Records to be read.*#1 by the tester, architect/);
    const lines = forPlanner(at(all), owed(at(all)), { whole });
    assert.ok(lines.some((line) => /Records to be read/.test(line)));
    const seated = wholeContext([journey(), under], SEATS, "2026-12-23");
    assert.notDeepEqual(forPlanner(at([journey(), under]), [], { whole: seated }), lines, "the next step is news");
  });

  test("no innovation pass is started while one is unfinished, but the operator's own ask for ideas is", () => {
    const fast = resolveHandoffs({ extends: "fast", mode: "on" }, null).map;
    const low = (all: Task[]) => owed({ ...at(all), map: fast, roles: [...roles, "innovator"], minIdeas: 5 }).filter((d) => d.event === "ideas.low");
    const open = task({ id: "3", parent: "1" });
    assert.deepEqual(low([journey(), open]), [], "what's begun is finished first");
    assert.equal(low([journey(), open, task({ id: "9", kind: "research", area: "ideas" })]).length, 1, "asked for");
    assert.equal(low([{ ...journey(), status: "done" }, under]).length, 1);
    assert.equal(low([task({ id: "1", kind: "journey" }), open]).length, 1, "journeys that needn't be whole hold nothing up");
  });

  test("an idea held out of code's hands isn't the planner's to start while it waits for a promotion", () => {
    const idea = task({ id: "5", by: "innovator", handsOff: { at: "2026-12-23T10:00:00.000Z", by: "planner", reason: "a look first" } });
    const started = (over: Partial<DispatchInput>) => owed({ ...at([idea]), ...over }).filter((d) => d.event === "task.ready");
    assert.equal(started({}).length, 1);
    assert.deepEqual(started({ ideasWait: ["5"] }), []);
  });

  test("the planner's own words say the panel is theirs, and never that code walks", () => {
    const planner = (raw: ReturnType<typeof wholeRaw>): string =>
      compile(loadTeam(makeRepo(raw, { ".a6g/handoffs.json": { extends: "flow", mode: "on" } }), { strict: false }), "planner");
    const raw = wholeRaw();
    const whole = planner({ ...raw, roles: { ...raw.roles, "ux-specialist": {} } });
    assert.match(whole, /\*\*Audit a finished journey\*\*.*Still yours: .*whose panel you seat/);
    assert.doesNotMatch(whole, /\*\*Walk the journey\*\*/);
    assert.match(whole, /\| walker \|.*uses the product as one person in a journey would/);
    const plain = planner(baseTeam({ board: "tasks", roles: { planner: {}, builder: {}, reviewer: {}, "ux-specialist": {}, walker: {} } }));
    assert.match(plain, /\*\*Walk the journey\*\*/);
    assert.doesNotMatch(plain, /whose panel you seat/);
  });

  test("past release.maxTasks no new idea is started, and everything else is", async () => {
    const w = await fakeWorld(
      baseTeam({
        board: "tasks",
        base: "main",
        roles: { planner: {}, builder: { limit: 4 }, reviewer: {} },
        tasks: { store: "files" },
        release: { maxTasks: 1 },
      })
    );
    try {
      commit(w.home, { ".a6g/handoffs.json": { extends: "flow", mode: "on" } }, "the map");
      const sha = commit(w.home, { "src/pay.ts": "export const pay = 1;\n" });
      const file = join(w.a6gHome, "teams", "fixture.json");
      const entry = JSON.parse(readFileSync(file, "utf8"));
      write(w.a6gHome, { "teams/fixture.json": { ...entry, tasks: { store: "files", lead: null }, branch: "a6g/next" } });
      write(w.run, { "planner-thread": "the-planner\n" });
      Object.assign(w.env, { FAKE_T3_DB: w.db, A6G_MACHINE_LOAD: "0" });
      const store = fileStore(w.run, "fixture");
      const add = async (fields: Partial<Task>): Promise<string> => {
        const { id: _id, version: _version, ...rest } = task(fields);
        return (await store.tasks.create(rest)).id;
      };
      await add({ status: "done", kind: "bug", sha });
      const idea = await add({ by: "innovator", files: ["src/new/"] });
      const bug = await add({ kind: "bug", severity: "major", files: ["src/pay.ts"] });
      const run = await a6g(["dispatch", "run", "fixture"], { cwd: w.home, env: w.env });
      assert.equal(run.code, 0, run.out);
      const starts = existsSync(`${w.db}.starts`) ? readFileSync(`${w.db}.starts`, "utf8") : "";
      assert.match(starts, new RegExp(`Claim task ${bug} and build it`), run.out);
      assert.doesNotMatch(starts, new RegExp(`Claim task ${idea} and build it`), "it waits until the operator promotes");
    } finally {
      await w.close();
    }
  });
});

describe("the app checklist, on a team whose journeys are whole", () => {
  test("a journey's panel stands for its walks, and the tests of its states for the states it was seen in", async () => {
    const home = makeRepo(wholeRaw(), {
      ".a6g/app.json": { kind: "web-app", level: "launch" },
      "e2e/pay.spec.ts": 'import { test } from "@playwright/test";\ntest("pays", async () => {});\n',
    });
    const run = tmp("a6g-run-");
    process.env.A6G_RUN = run;
    try {
      const app = loadApp(home) as NonNullable<ReturnType<typeof loadApp>>;
      const team = loadTeam(home, { strict: false });
      const store = fileStore(run, "fixture");
      const lines = async (): Promise<Standing[]> => {
        const all = standings(app, await gather(home, team, app));
        return ["walked", "states"].map((id) => all.find((l) => l.id === id) as Standing);
      };
      const sha = git(home, "rev-parse", "HEAD");
      const { id: _i, version: _v, ...whole } = journey();
      const one = await store.tasks.create(whole);
      const { id: _i2, version: _v2, ...child } = task({ parent: one.id, status: "done", sha });
      await store.tasks.create(child);

      const [walked, states] = await lines();
      assert.equal(walked?.state, "open");
      assert.match(walked?.what ?? "", /waits for \d of its panel/, "never that walks are off");
      assert.match(states?.what ?? "", /no run of the suite/);

      const spec = (...tags: string[]): SpecResult => ({ id: "s1", file: "e2e/pay.spec.ts", title: "pays", project: "", tags, outcome: "passed" });
      const ran = (...tags: string[]): void => {
        const record = { commit: sha, at: new Date().toISOString(), ran: true, timedOut: false, status: 0, specs: [spec(...tags)], errors: [] };
        write(home, { ".a6g/run/state/e2e/history.json": [record] });
      };
      ran(`@journey-${one.id}`, "@state-given", "@state-choosing");
      assert.match((await lines())[1]?.what ?? "", /no passing test for 1 of its states.*refused/);
      ran(`@journey-${one.id}`, "@state-given", "@state-refused", "@state-choosing");
      assert.equal((await lines())[1]?.state, "proven");

      const now = (await store.tasks.get(one.id)) as Task & { journey: JourneyWhole };
      const all = await store.tasks.all();
      const covers = [`${all.find((t) => t.parent === one.id)?.id}@${sha}`];
      const verdicts = panelStands(now, all, SEATS).map(({ seat }) => ({
        seat,
        verdict: "pass" as const,
        did: "used it from the first page to the last",
        found: [],
        ...(seat === "tester" ? { tried: read().varies.map((v) => v.id) } : {}),
        sha,
        covers,
        edition: 1,
        round: 1,
        at: new Date().toISOString(),
      }));
      await store.tasks.replace({ ...now, journey: { ...now.journey, verdicts } });
      const [passed] = await lines();
      assert.deepEqual([passed?.state, passed?.what], ["proven", "every journey's panel used it and passed it, a walker for each person in it first"]);

      const { id: _i3, version: _v3, ...bare } = task({ kind: "journey", title: "An older one" });
      const old = await store.tasks.create(bare);
      assert.match((await lines())[0]?.what ?? "", new RegExp(`journey ${old.id} keeps no record`));
    } finally {
      delete process.env.A6G_RUN;
    }
  });
});

describe("what a whole journey waits for", () => {
  test("a task settled with another, whose own commit never merged, keeps no seat from passing it", async () => {
    const home = makeRepo(wholeRaw());
    const run = tmp("a6g-run-");
    const store = fileStore(run, "fixture");
    const create = async (t: Task): Promise<string> => {
      const { id: _id, version: _version, ...rest } = t;
      return (await store.tasks.create(rest)).id;
    };
    const one = await create(journey());
    await create(task({ parent: one, status: "done", sha: commit(home, { "src/pay.ts": "export const pay = 1;\n" }) }));
    const stray = git(home, "commit-tree", "HEAD^{tree}", "-m", "handed in, and never merged");
    await create(task({ parent: one, status: "done", sha: stray }));
    const env = { A6G_HOME_DIR: home, A6G_TEAM: "fixture", A6G_ROLE: "architect", A6G_RUN: run };
    const passed = await a6g(["journey", "verdict", one, "pass", "--did", "read every change as one, and looked for a second way to pay"], {
      cwd: home,
      env,
    });
    assert.equal(passed.code, 0, passed.out);
    const now = (await store.tasks.get(one)) as Task & { journey: JourneyWhole };
    assert.equal(panelStands(now, await store.tasks.all(), ["architect"])[0]?.state, "passed");
    // Its branch merging after all makes it something they haven't seen, and so does any other.
    const late = commit(home, { "src/late.ts": "export const late = 1;\n" });
    const strayTask = (await store.tasks.all()).find((t) => t.sha === stray) as Task;
    await closeMerged(store, [strayTask.id], { branch: "a6g/b3-late", sha: late });
    assert.equal((await store.tasks.get(strayTask.id))?.sha, late);
    assert.match(panelStands(now, await store.tasks.all(), ["architect"])[0]?.why ?? "", new RegExp(`merged since it passed: #${strayTask.id}`));
    // A commit this checkout doesn't have is no excuse where the merge queue says it merged.
    const gone = "d".repeat(40);
    const history = [{ at: new Date().toISOString(), by: "merge-queue", what: "", from: "review" as const, to: "done" as const, sha: gone }];
    const elsewhere = await create(task({ parent: one, status: "done", sha: gone, history }));
    const refused = await a6g(["journey", "verdict", one, "pass", "--did", "read every change as one, and looked for a second way to pay"], {
      cwd: home,
      env,
    });
    assert.equal(refused.code, 2);
    assert.match(refused.out, new RegExp(`doesn't hold.*#${elsewhere}`));
    await create(task({ parent: one, status: "done", sha: commit(home, { "src/pay.ts": "export const pay = 2;\n" }) }));
    assert.equal(panelStands(now, await store.tasks.all(), ["architect"])[0]?.state, "again");
  });

  test("what the operator put live with a release waits for no promotion", () => {
    const home = makeRepo(wholeRaw({ base: "main", release: { maxTasks: 1 } }));
    const team = loadTeam(home);
    const one = task({ status: "done", sha: commit(home, { "db/migrations/004.sql": "ALTER TABLE gifts DROP COLUMN note;\n" }) });
    const head = git(home, "rev-parse", "HEAD");
    const two = task({ status: "done", sha: commit(home, { "src/b.ts": "2\n" }) });
    const waits = (): string[] | undefined => unreleased(home, team, [one, two])?.tasks.map((t) => t.id);
    assert.deepEqual(waits(), [one.id, two.id]);
    assert.equal(releaseState(home, team, [one, two]).data.length, 1);
    writeLive(home, team, { release: "r1", commit: head, at: "2026-12-20T00:00:00.000Z" } as Parameters<typeof writeLive>[2]);
    assert.deepEqual(waits(), [two.id]);
    // Nor is a change to stored data that's live already said to be waiting.
    const state = releaseState(home, team, [one, two]);
    assert.deepEqual([state.waiting?.from, state.data], [head, []]);
  });

  test("the checklist asks for what the team does, and files no walk nobody there can make", () => {
    const home = makeRepo(wholeRaw(), { ".a6g/app.json": { kind: "web-app", level: "launch" } });
    const plain = loadApp(home) as App;
    const app = forTeam(plain, loadTeam(home));
    const open = (of: App): Standing[] =>
      ["walked", "states"].map((id) => ({ id, title: of.lines[id]?.title, state: "open", what: "", at: null, tasks: [] }) as unknown as Standing);
    assert.deepEqual(
      [app.lines["walked"]?.title, plain.lines["walked"]?.title.includes("twice")],
      ["Every journey's panel has used it and passed it", true]
    );
    const { file, kept } = linesToFile(app, open(app), []);
    assert.deepEqual([file, kept.map((k) => k.line)], [[], ["walked", "states"]]);
    assert.equal(linesToFile(plain, open(plain), []).file.length, 2, "any other team's are filed");
  });

  test("a backup has a walk's record and production's names, never the sign-in the walk began with", async () => {
    const run = tmp("a6g-run-");
    const home = makeRepo(wholeRaw(), {
      ".a6g/run/state/walks/1/walk.json": { id: "1" },
      ".a6g/run/state/walks/1/start.json": { cookies: ["a session"] },
      ".a6g/run/state/walks/1/live.json": { port: 1, token: "t" },
      ".a6g/run/state/walks/1/browser.log": "it began\n",
      ".a6g/run/state/production-names.json": { at: "2026-12-20", names: ["MAIL_FROM"] },
    });
    const { files } = await contentsOf(home, run, fileStore(run, "fixture"));
    assert.deepEqual(Object.keys(files.state).sort(), ["production-names.json", "walks/1/walk.json"]);
  });

  test("production's names are the operator's to give, wherever the options stand, and status takes no loose words", async () => {
    const home = makeRepo(wholeRaw());
    const forms = ["settings --none", "--team fixture settings --none", "--json settings --none"].map((words) => `a6g release ${words}`);
    await holds(["planner", "builder", "tester"].flatMap((role) => forms.map((command) => bash(home, role, command, "refuse"))));
    const loose = await a6g(["release", "status", "nosuchteam"], { cwd: home });
    assert.equal(loose.code, 2);
    assert.match(loose.out, /nosuchteam: a team is named with --team/);
  });
});

describe("one walker, two ways to walk", () => {
  test("the team's setting says which, and each has an agent of its own by the name it's started by", () => {
    for (const whole of [true, false]) {
      const { team } = normalize(whole ? wholeRaw() : baseTeam({ board: "tasks", roles: { planner: {}, walker: {} } }), "/x");
      const name = agentOf("walker", team.roles["walker"], isBlind(team, "walker")).replace(/^a6g:/, "");
      assert.equal(name, whole ? "walker-blind" : "walker");
      assert.match(readFileSync(join(ROOT, "plugin/agents", `${name}.md`), "utf8"), new RegExp(`^---\\nname: ${name}\\n`));
    }
  });
  test("a6g check refuses the checklist's walks beside whole journeys, and containers with them", async () => {
    const both = makeRepo(wholeRaw(), { ".a6g/app.json": { kind: "web-app", level: "launch", walks: {} } });
    assert.match((await a6g(["check", both], { cwd: both })).out, /^FAIL {2}app\.json turns walks on, and team\.json journeys\.whole/m);
    const one = makeRepo(wholeRaw(), { ".a6g/app.json": { kind: "web-app", level: "launch" } });
    assert.doesNotMatch((await a6g(["check", one], { cwd: one })).out, /turns walks on/);
    assert.match(normalize(wholeRaw({ sandbox: true }), "/x").problems.join("\n"), /sandbox: not with whole journeys yet/);
    assert.doesNotMatch(normalize(baseTeam({ board: "tasks", sandbox: true }), "/x").problems.join("\n"), /whole journeys/);
  });
});
